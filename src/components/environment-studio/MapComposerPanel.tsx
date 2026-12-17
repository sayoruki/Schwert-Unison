import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Building2,
  CheckCircle2,
  Copy,
  Eraser,
  Eye,
  EyeOff,
  GitBranch,
  Hand,
  Layers,
  Link2,
  Lock,
  MousePointer2,
  PaintBucket,
  Paintbrush,
  Plus,
  Redo2,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  UserCheck,
} from 'lucide-react';
import {
  type EnvironmentMapProject,
  type EnvironmentObjectDefRecord,
  type MapCollisionModeValue,
  type MapDefinitionsLookup,
  type MapDependencyIntegrityReport,
  type MapDepthTestActor,
  type MapRevision,
  type MapRevisionComparison,
  type ModularStructureDefRecord,
  type TerrainTileSetRecord,
  type TerrainTransitionRole,
  TerrainTransitionRoleSchema,
  clearCollisionCellOverride,
  commitDraftToUndoHistory,
  compareMapRevisions,
  createMapUndoHistory,
  deleteObjectInstance,
  deleteStructureInstance,
  duplicateObjectInstance,
  duplicateStructureInstance,
  eraseTerrainCell,
  moveObjectInstance,
  moveStructureInstance,
  paintTerrainCell,
  paintTerrainRect,
  placeObjectInstance,
  placeStructureInstance,
  redoMapHistory,
  selectDeterministicTransitionTile,
  setCollisionCellOverride,
  toggleTerrainLayerLock,
  toggleTerrainLayerVisibility,
  undoMapHistory,
  updateObjectInstance,
  updateStructureInstance,
  updateStructurePartOverride,
} from '../../environment-studio/index.ts';
import type { PixelBuffer } from '../../pixel-editor/index.ts';
import { MapComposerCanvas, type MapComposerTool } from './MapComposerCanvas.tsx';

export interface MapComposerPanelProps {
  maps: EnvironmentMapProject[];
  terrainSets: TerrainTileSetRecord[];
  objects: EnvironmentObjectDefRecord[];
  structures: ModularStructureDefRecord[];
  buffersBySha: Record<string, PixelBuffer | undefined>;
  onEnsureBlobsLoaded: (shas: string[]) => Promise<void>;
  onReloadAll: () => Promise<void>;
}

const FALLBACK_HOMESTEAD_TILES = [
  { tileId: 'grass_center', label: 'Grass Center', category: 'grass' },
  { tileId: 'grass_flower_tuft', label: 'Grass Flower Tuft', category: 'grass' },
  { tileId: 'path_center', label: 'Cobblestone / Dirt Path', category: 'cobblestone' },
  { tileId: 'water_center', label: 'River Water', category: 'water' },
  { tileId: 'water_west_edge', label: 'River West Bank', category: 'water' },
  { tileId: 'water_east_edge', label: 'River East Bank', category: 'water' },
  { tileId: 'raised_bank_center', label: 'Raised Bank Ground', category: 'grass' },
  { tileId: 'waterfall_cascade', label: 'Waterfall Cascade', category: 'waterfall' },
];

export function MapComposerPanel({
  maps,
  terrainSets,
  objects,
  structures,
  buffersBySha,
  onEnsureBlobsLoaded,
  onReloadAll,
}: MapComposerPanelProps) {
  const [selectedMapId, setSelectedMapId] = useState<string>(maps[0]?.mapId ?? '');
  const selectedMap = useMemo(
    () => maps.find((m) => m.mapId === selectedMapId) ?? maps[0] ?? null,
    [maps, selectedMapId],
  );

  const [inspectedRevId, setInspectedRevId] = useState<string>(
    selectedMap?.currentRevisionId ?? '',
  );

  useEffect(() => {
    if (maps.length > 0 && !maps.some((m) => m.mapId === selectedMapId)) {
      setSelectedMapId(maps[0].mapId);
    }
  }, [maps, selectedMapId]);

  useEffect(() => {
    if (selectedMap) {
      setInspectedRevId(selectedMap.currentRevisionId);
    } else {
      setInspectedRevId('');
    }
  }, [selectedMap?.mapId, selectedMap?.currentRevisionId]);

  const activeSavedRevision = useMemo(() => {
    if (!selectedMap) return null;
    return (
      selectedMap.revisions.find((r) => r.revisionId === inspectedRevId) ??
      selectedMap.revisions[selectedMap.revisions.length - 1]
    );
  }, [selectedMap, inspectedRevId]);

  const isViewingHistorical = Boolean(
    selectedMap &&
      activeSavedRevision &&
      activeSavedRevision.revisionId !== selectedMap.currentRevisionId,
  );

  const [undoHistory, setUndoHistory] = useState(() =>
    activeSavedRevision ? createMapUndoHistory(activeSavedRevision) : null,
  );

  useEffect(() => {
    if (activeSavedRevision) {
      setUndoHistory(createMapUndoHistory(activeSavedRevision));
      setSelectedInstanceId(null);
      setIntegrityReport(null);
    } else {
      setUndoHistory(null);
    }
  }, [activeSavedRevision?.revisionId]);

  const draft = undoHistory?.present ?? null;

  // Build exact Stage A pinned revision lookup (never substituting currentRevisionId!)
  const lookup = useMemo<MapDefinitionsLookup>(() => {
    const terrainSetsByRevisionId: MapDefinitionsLookup['terrainSetsByRevisionId'] = {};
    for (const ts of terrainSets) {
      for (const rev of ts.revisions) {
        terrainSetsByRevisionId[rev.revisionId] = rev;
      }
    }
    const objectsByRevisionId: MapDefinitionsLookup['objectsByRevisionId'] = {};
    for (const obj of objects) {
      for (const rev of obj.revisions) {
        objectsByRevisionId[rev.revisionId] = rev;
      }
    }
    const structuresByRevisionId: MapDefinitionsLookup['structuresByRevisionId'] = {};
    for (const st of structures) {
      for (const rev of st.revisions) {
        structuresByRevisionId[rev.revisionId] = rev;
      }
    }
    return {
      terrainSetsByRevisionId,
      objectsByRevisionId,
      structuresByRevisionId,
    };
  }, [terrainSets, objects, structures]);

  // Ensure all PNG blobs pinned by the active draft are loaded into memory
  useEffect(() => {
    if (!draft) return;
    const shas: string[] = [];
    for (const pin of draft.dependencyPins) {
      for (const ref of pin.referencedAssets) {
        shas.push(ref.sourceBlobSha256);
      }
    }
    if (shas.length > 0) {
      void onEnsureBlobsLoaded(shas);
    }
  }, [draft, onEnsureBlobsLoaded]);

  const [activeTool, setActiveTool] = useState<MapComposerTool>('select');
  const [activeLayerId, setActiveLayerId] = useState<string>('layer_base_ground');
  const [selectedTerrainSetId, setSelectedTerrainSetId] = useState<string>(
    terrainSets[0]?.terrainSetId ?? '',
  );
  const [selectedTileId, setSelectedTileId] = useState<string>('grass_center');
  const [selectedTransitionRole, setSelectedTransitionRole] =
    useState<TerrainTransitionRole>('center');

  const [selectedObjectDefId, setSelectedObjectDefId] = useState<string>(
    objects[0]?.objectDefId ?? '',
  );
  const [selectedStructureDefId, setSelectedStructureDefId] = useState<string>(
    structures[0]?.structureDefId ?? '',
  );
  const [collisionBrushMode, setCollisionBrushMode] = useState<MapCollisionModeValue | 'clear'>(
    'blocked',
  );

  const [selectedInstanceId, setSelectedInstanceId] = useState<string | null>(null);
  const [depthPreviewEnabled, setDepthPreviewEnabled] = useState(true);
  const [testActor, setTestActor] = useState<MapDepthTestActor>({
    actorId: 'depth_test_actor',
    label: 'Test Actor',
    worldX: 304,
    worldY: 368,
    elevationTier: 0,
    width: 28,
    height: 44,
  });

  useEffect(() => {
    if (draft?.spawnPoints[0]) {
      setTestActor((prev) => ({
        ...prev,
        worldX: draft.spawnPoints[0].worldX,
        worldY: draft.spawnPoints[0].worldY,
        elevationTier: draft.spawnPoints[0].elevationTier,
      }));
    }
  }, [draft?.mapId]);

  const [showNewMapForm, setShowNewMapForm] = useState(false);
  const [newMapTitle, setNewMapTitle] = useState('');
  const [newMapCols, setNewMapCols] = useState(32);
  const [newMapRows, setNewMapRows] = useState(24);
  const [newMapTileW, setNewMapTileW] = useState(32);
  const [newMapTileH, setNewMapTileH] = useState(32);

  const [revSummary, setRevSummary] = useState('');
  const [compareFromRevId, setCompareFromRevId] = useState('');
  const [showComparePanel, setShowComparePanel] = useState(false);
  const [slotBindingsDraft, setSlotBindingsDraft] = useState<Record<string, string>>({});

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerInfo, setBannerInfo] = useState<string | null>(null);
  const [integrityReport, setIntegrityReport] = useState<MapDependencyIntegrityReport | null>(null);

  const activeTerrainSet = useMemo(
    () => terrainSets.find((t) => t.terrainSetId === selectedTerrainSetId) ?? terrainSets[0] ?? null,
    [terrainSets, selectedTerrainSetId],
  );
  const activeTerrainSetRev = useMemo(
    () =>
      activeTerrainSet?.revisions.find((r) => r.revisionId === activeTerrainSet.currentRevisionId) ??
      activeTerrainSet?.revisions[activeTerrainSet.revisions.length - 1] ??
      null,
    [activeTerrainSet],
  );

  const commitDraft = useCallback(
    (updater: (current: MapRevision) => MapRevision) => {
      if (isViewingHistorical) {
        setBannerError(
          'Historical revisions are immutable. Switch to the current revision or click "Branch From Rev" to edit.',
        );
        return;
      }
      setUndoHistory((prev) => {
        if (!prev) return prev;
        const next = updater(prev.present);
        return commitDraftToUndoHistory(prev, next);
      });
    },
    [isViewingHistorical],
  );

  const handleUndo = useCallback(() => {
    setUndoHistory((prev) => (prev ? undoMapHistory(prev) : prev));
  }, []);

  const handleRedo = useCallback(() => {
    setUndoHistory((prev) => (prev ? redoMapHistory(prev) : prev));
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
          e.preventDefault();
          handleUndo();
        }
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))
      ) {
        if (document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
          e.preventDefault();
          handleRedo();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);

  const createEmptyMap = async () => {
    if (!newMapTitle.trim()) {
      setBannerError('Map title is required.');
      return;
    }
    setBusyAction('create_map');
    setBannerError(null);
    setBannerInfo(null);
    try {
      const res = await fetch('/api/environment/maps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newMapTitle.trim(),
          template: 'empty',
          gridConfig: {
            columns: newMapCols,
            rows: newMapRows,
            tileWidth: newMapTileW,
            tileHeight: newMapTileH,
          },
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setBannerError(json.error?.message ?? 'Failed to create map project.');
        return;
      }
      await onReloadAll();
      setSelectedMapId(json.mapProject.mapId);
      setInspectedRevId(json.mapProject.currentRevisionId);
      setShowNewMapForm(false);
      setNewMapTitle('');
      setIntegrityReport(json.integrity);
      setBannerInfo(`Created map "${json.mapProject.title}" (Rev 1).`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Network error creating map.');
    } finally {
      setBusyAction(null);
    }
  };

  const createHomesteadSeed = async () => {
    setBusyAction('create_homestead');
    setBannerError(null);
    setBannerInfo(null);
    const existingCount = maps.filter((m) =>
      m.slug.startsWith('small-riverside-homestead'),
    ).length;
    const suffix = existingCount > 0 ? ` ${existingCount + 1}` : '';
    try {
      const res = await fetch('/api/environment/maps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `Small Riverside Homestead${suffix}`,
          template: 'small_riverside_homestead',
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setBannerError(json.error?.message ?? 'Failed to create Small Riverside Homestead.');
        return;
      }
      await onReloadAll();
      setSelectedMapId(json.mapProject.mapId);
      setInspectedRevId(json.mapProject.currentRevisionId);
      setIntegrityReport(json.integrity);
      setBannerInfo(
        `Created editable "${json.mapProject.title}" (${json.mapProject.revisions[0].missingAssetSlots.length} production PNG slots ready for binding).`,
      );
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Network error creating Homestead.');
    } finally {
      setBusyAction(null);
    }
  };

  const saveRevision = async (operation: 'update' | 'branch_from_revision') => {
    if (!selectedMap || !draft) return;
    const summaryText =
      revSummary.trim() ||
      (operation === 'branch_from_revision'
        ? `Branched new map revision from Rev ${activeSavedRevision?.revisionNumber ?? 1}.`
        : `Updated map layout in composer.`);
    setBusyAction('save_rev');
    setBannerError(null);
    setBannerInfo(null);
    try {
      const res = await fetch(
        `/api/environment/maps/${encodeURIComponent(selectedMap.mapId)}/revisions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentRevisionId: activeSavedRevision?.revisionId ?? selectedMap.currentRevisionId,
            operation,
            summary: summaryText,
            gridConfig: draft.gridConfig,
            terrainLayers: draft.terrainLayers,
            placedObjects: draft.placedObjects,
            placedStructures: draft.placedStructures,
            collisionData: draft.collisionData,
            elevationData: draft.elevationData,
            spawnPoints: draft.spawnPoints,
            missingAssetSlots: draft.missingAssetSlots,
            notes: draft.notes,
          }),
        },
      );
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setBannerError(json.error?.message ?? 'Failed to save immutable map revision.');
        return;
      }
      setRevSummary('');
      setIntegrityReport(json.integrity);
      await onReloadAll();
      setInspectedRevId(json.revision.revisionId);
      setBannerInfo(
        `Saved immutable Rev ${json.revision.revisionNumber} ("${json.revision.summary}").`,
      );
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Network error saving revision.');
    } finally {
      setBusyAction(null);
    }
  };

  const validateCurrentRevision = async () => {
    if (!selectedMap || !activeSavedRevision) return;
    setBusyAction('validate');
    setBannerError(null);
    try {
      const res = await fetch(
        `/api/environment/maps/${encodeURIComponent(selectedMap.mapId)}/validate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revisionId: activeSavedRevision.revisionId }),
        },
      );
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setBannerError(json.error?.message ?? 'Dependency validation failed.');
        return;
      }
      setIntegrityReport(json.integrity);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Network error validating map.');
    } finally {
      setBusyAction(null);
    }
  };

  const bindAssetSlot = async (
    slotId: string,
    role: 'terrain_set' | 'environment_object' | 'modular_structure',
  ) => {
    if (!selectedMap) return;
    const defId = slotBindingsDraft[slotId];
    if (!defId) {
      setBannerError('Select a registered Stage A definition before binding.');
      return;
    }
    setBusyAction(`bind:${slotId}`);
    setBannerError(null);
    setBannerInfo(null);
    try {
      const res = await fetch(
        `/api/environment/maps/${encodeURIComponent(selectedMap.mapId)}/bind-slot`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slotId,
            definitionKind: role,
            definitionId: defId,
          }),
        },
      );
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setBannerError(json.error?.message ?? 'Failed to bind asset slot.');
        return;
      }
      setIntegrityReport(json.integrity);
      await onReloadAll();
      setInspectedRevId(json.revision.revisionId);
      setBannerInfo(`Bound "${slotId}" to Stage A definition in Rev ${json.revision.revisionNumber}.`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Network error binding asset slot.');
    } finally {
      setBusyAction(null);
    }
  };

  const selectedObject = useMemo(
    () => draft?.placedObjects.find((o) => o.instanceId === selectedInstanceId) ?? null,
    [draft, selectedInstanceId],
  );
  const selectedStructure = useMemo(
    () => draft?.placedStructures.find((s) => s.instanceId === selectedInstanceId) ?? null,
    [draft, selectedInstanceId],
  );

  const comparison = useMemo<MapRevisionComparison | null>(() => {
    if (!selectedMap || !activeSavedRevision || !showComparePanel) return null;
    const fromRev =
      selectedMap.revisions.find((r) => r.revisionId === compareFromRevId) ??
      selectedMap.revisions[0];
    if (!fromRev) return null;
    return compareMapRevisions(fromRev, activeSavedRevision);
  }, [selectedMap, activeSavedRevision, compareFromRevId, showComparePanel]);

  const buildCurrentCellPayload = () => {
    if (activeTerrainSet && activeTerrainSetRev) {
      const chosenTile =
        activeTerrainSetRev.tiles.find((t) => t.tileId === selectedTileId) ??
        selectDeterministicTransitionTile(activeTerrainSetRev, selectedTransitionRole) ??
        activeTerrainSetRev.tiles[0];
      return {
        terrainSetId: activeTerrainSet.terrainSetId,
        terrainSetRevisionId: activeTerrainSetRev.revisionId,
        tileId: chosenTile?.tileId ?? selectedTileId,
        missingAssetSlotId: null,
        transitionRole: selectedTransitionRole,
        walkableOverride: 'inherit' as const,
        elevationTierOffset: 0,
      };
    }
    return {
      terrainSetId: null,
      terrainSetRevisionId: null,
      tileId: selectedTileId || 'grass_center',
      missingAssetSlotId: 'slot_terrain_homestead',
      transitionRole: selectedTransitionRole,
      walkableOverride:
        selectedTileId === 'water_center'
          ? ('water' as const)
          : selectedTileId.includes('path')
            ? ('walkable' as const)
            : ('inherit' as const),
      elevationTierOffset: 0,
    };
  };

  const handleSelectInstanceAt = (worldX: number, worldY: number) => {
    if (!draft) return;
    // Check objects first (hit test near ground anchor / visual bounds)
    for (let i = draft.placedObjects.length - 1; i >= 0; i -= 1) {
      const obj = draft.placedObjects[i];
      const defRev = obj.objectRevisionId ? lookup.objectsByRevisionId[obj.objectRevisionId] : undefined;
      const reg = defRev
        ? defRev.sourceAsset.sourceRegion ?? defRev.sourceAsset.naturalDimensions
        : {
            width: obj.blueprintFallback?.visualWidth ?? 32,
            height: obj.blueprintFallback?.visualHeight ?? 32,
          };
      const ax = defRev ? defRev.groundAnchor.x : (obj.blueprintFallback?.groundAnchorX ?? 16);
      const ay = defRev ? defRev.groundAnchor.y : (obj.blueprintFallback?.groundAnchorY ?? 28);
      const left = obj.worldX - ax * obj.scale;
      const top = obj.worldY - ay * obj.scale;
      if (
        worldX >= left &&
        worldX <= left + reg.width * obj.scale &&
        worldY >= top &&
        worldY <= top + reg.height * obj.scale
      ) {
        setSelectedInstanceId(obj.instanceId);
        return;
      }
    }
    // Check modular structures
    for (let i = draft.placedStructures.length - 1; i >= 0; i -= 1) {
      const st = draft.placedStructures[i];
      const defRev = st.structureRevisionId
        ? lookup.structuresByRevisionId[st.structureRevisionId]
        : undefined;
      const fw = (defRev?.footprintWidth ?? st.blueprintFallback?.footprintWidth ?? 64) * st.scale;
      const fh = (defRev?.footprintHeight ?? st.blueprintFallback?.footprintHeight ?? 64) * st.scale;
      if (worldX >= st.worldX && worldX <= st.worldX + fw && worldY >= st.worldY && worldY <= st.worldY + fh) {
        setSelectedInstanceId(st.instanceId);
        return;
      }
    }
    setSelectedInstanceId(null);
  };

  const handlePlaceAt = (worldX: number, worldY: number) => {
    if (!draft) return;
    if (activeTool === 'place_object') {
      const def = objects.find((o) => o.objectDefId === selectedObjectDefId) ?? objects[0];
      if (!def) {
        setBannerError('Register an Environment Object definition in Stage A before placing objects.');
        return;
      }
      const rev =
        def.revisions.find((r) => r.revisionId === def.currentRevisionId) ??
        def.revisions[def.revisions.length - 1];
      const newId = `obj_${Date.now().toString(36)}`;
      commitDraft((cur) =>
        placeObjectInstance(cur, {
          instanceId: newId,
          label: def.title,
          objectDefId: def.objectDefId,
          objectRevisionId: rev.revisionId,
          missingAssetSlotId: null,
          blueprintFallback: null,
          worldX,
          worldY,
          scale: 1,
          orientation: rev.orientation,
          depthOffset: 0,
          elevationTier: rev.elevation.elevationTier,
          visible: true,
          snapToGrid: false,
        }),
      );
      setSelectedInstanceId(newId);
    } else if (activeTool === 'place_structure') {
      const def =
        structures.find((s) => s.structureDefId === selectedStructureDefId) ?? structures[0];
      if (!def) {
        setBannerError(
          'Register a Modular Structure definition in Stage A before placing structures.',
        );
        return;
      }
      const rev =
        def.revisions.find((r) => r.revisionId === def.currentRevisionId) ??
        def.revisions[def.revisions.length - 1];
      const newId = `str_${Date.now().toString(36)}`;
      commitDraft((cur) =>
        placeStructureInstance(cur, {
          instanceId: newId,
          label: def.title,
          structureDefId: def.structureDefId,
          structureRevisionId: rev.revisionId,
          missingAssetSlotId: null,
          blueprintFallback: null,
          worldX,
          worldY,
          scale: 1,
          depthOffset: 0,
          elevationTier: rev.elevation.elevationTier,
          visible: true,
          snapToGrid: true,
          partOverrides: [],
        }),
      );
      setSelectedInstanceId(newId);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Map Project & Revision Controls */}
      <div className="rounded-xl border border-slate-800 bg-[#0d121c] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Select Map Project"
              value={selectedMap?.mapId ?? ''}
              onChange={(e) => setSelectedMapId(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white focus:outline-none"
            >
              {maps.length === 0 && <option value="">No maps created yet</option>}
              {maps.map((m) => (
                <option key={m.mapId} value={m.mapId}>
                  {m.title} (Rev {m.currentRevision})
                </option>
              ))}
            </select>

            {selectedMap && (
              <select
                aria-label="Inspect Map Revision"
                value={activeSavedRevision?.revisionId ?? ''}
                onChange={(e) => setInspectedRevId(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-200 focus:outline-none"
              >
                {selectedMap.revisions.map((r) => (
                  <option key={r.revisionId} value={r.revisionId}>
                    Rev {r.revisionNumber} · {r.operation}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => setShowNewMapForm((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New Map</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void createHomesteadSeed()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600/90 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Create Small Riverside Homestead</span>
            </button>
          </div>

          {draft && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-label="Undo map edit"
                disabled={!undoHistory || undoHistory.past.length === 0 || isViewingHistorical}
                onClick={handleUndo}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40"
              >
                <Undo2 className="h-3.5 w-3.5" />
                <span>Undo</span>
              </button>

              <button
                type="button"
                aria-label="Redo map edit"
                disabled={!undoHistory || undoHistory.future.length === 0 || isViewingHistorical}
                onClick={handleRedo}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40"
              >
                <Redo2 className="h-3.5 w-3.5" />
                <span>Redo</span>
              </button>

              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void validateCurrentRevision()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                <span>Validate Dependencies</span>
              </button>

              {selectedMap && selectedMap.revisions.length > 1 && (
                <button
                  type="button"
                  onClick={() => setShowComparePanel((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                >
                  <span>Compare Revs</span>
                </button>
              )}
            </div>
          )}
        </div>

        {showNewMapForm && (
          <div className="grid grid-cols-1 md:grid-cols-6 gap-2.5 rounded-lg border border-slate-700 bg-slate-900/70 p-3 text-xs">
            <input
              type="text"
              placeholder="New Map Title..."
              value={newMapTitle}
              onChange={(e) => setNewMapTitle(e.target.value)}
              className="md:col-span-2 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            />
            <label className="flex items-center gap-1.5 text-slate-300">
              <span>Cols</span>
              <input
                type="number"
                min={4}
                max={256}
                value={newMapCols}
                onChange={(e) => setNewMapCols(Math.max(4, Number(e.target.value) || 32))}
                className="w-16 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white font-mono"
              />
            </label>
            <label className="flex items-center gap-1.5 text-slate-300">
              <span>Rows</span>
              <input
                type="number"
                min={4}
                max={256}
                value={newMapRows}
                onChange={(e) => setNewMapRows(Math.max(4, Number(e.target.value) || 24))}
                className="w-16 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white font-mono"
              />
            </label>
            <label className="flex items-center gap-1.5 text-slate-300">
              <span>Tile px</span>
              <input
                type="number"
                min={8}
                max={256}
                value={newMapTileW}
                onChange={(e) => {
                  const v = Math.max(8, Number(e.target.value) || 32);
                  setNewMapTileW(v);
                  setNewMapTileH(v);
                }}
                className="w-16 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white font-mono"
              />
            </label>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void createEmptyMap()}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              Create Map
            </button>
          </div>
        )}

        {draft && (
          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-800/80">
            <input
              type="text"
              placeholder="Revision summary (e.g., Adjusted cottage path & bridge railings)..."
              value={revSummary}
              onChange={(e) => setRevSummary(e.target.value)}
              className="flex-1 min-w-[220px] rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500"
            />
            {isViewingHistorical ? (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void saveRevision('branch_from_revision')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-amber-500 disabled:opacity-50"
              >
                <GitBranch className="h-3.5 w-3.5" />
                <span>Branch From Rev {activeSavedRevision?.revisionNumber}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void saveRevision('update')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                <span>Save Immutable Rev {(selectedMap?.currentRevision ?? 1) + 1}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {isViewingHistorical && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-4 py-2 text-xs text-amber-200 flex items-center justify-between gap-2">
          <span>
            Viewing historical immutable Rev {activeSavedRevision?.revisionNumber}. Direct edits are
            disabled; branch to create a new revision from this snapshot.
          </span>
          <button
            type="button"
            onClick={() => setInspectedRevId(selectedMap?.currentRevisionId ?? '')}
            className="rounded border border-amber-400/50 px-2.5 py-1 text-[11px] font-medium hover:bg-amber-500/20"
          >
            Jump to Current Rev {selectedMap?.currentRevision}
          </button>
        </div>
      )}

      {showComparePanel && comparison && selectedMap && (
        <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/20 p-3 text-xs text-slate-200 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-indigo-200">
              Revision Comparison: Rev {comparison.fromRevisionNumber} → Rev{' '}
              {comparison.toRevisionNumber}
            </span>
            <select
              aria-label="Compare base revision"
              value={compareFromRevId || selectedMap.revisions[0]?.revisionId}
              onChange={(e) => setCompareFromRevId(e.target.value)}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs"
            >
              {selectedMap.revisions.map((r) => (
                <option key={r.revisionId} value={r.revisionId}>
                  Base Rev {r.revisionNumber}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 font-mono text-[11px]">
            <div>Changed Terrain Cells: {comparison.changedTerrainCells}</div>
            <div>
              Objects: +{comparison.addedObjects.length} / -{comparison.removedObjects.length} /
              moved {comparison.movedObjects.length}
            </div>
            <div>
              Structures: +{comparison.addedStructures.length} / -{comparison.removedStructures.length} /
              moved {comparison.movedStructures.length}
            </div>
            <div>
              Pins Changed: {comparison.changedDependencyPins ? 'Yes' : 'No'} · Elevation Delta:{' '}
              {comparison.changedElevationRegions}
            </div>
          </div>
        </div>
      )}

      {bannerError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 py-2.5 text-xs text-rose-200"
        >
          {bannerError}
        </div>
      )}

      {bannerInfo && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-200">
          {bannerInfo}
        </div>
      )}

      {!draft ? (
        <div className="rounded-xl border border-slate-800 bg-[#0d121c] p-10 text-center space-y-3">
          <p className="text-sm font-medium text-slate-200">
            No 2.5D Map Projects Found
          </p>
          <p className="text-xs text-slate-400 max-w-lg mx-auto">
            Create a blank grid map or seed the editable Small Riverside Homestead composition to
            inspect multi-layer terrain, modular structures, collision walkability, elevation, and
            2.5D sorting.
          </p>
          <button
            type="button"
            onClick={() => void createHomesteadSeed()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Create Small Riverside Homestead</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          {/* Left Rail: Tools, Layers & Palette */}
          <div className="xl:col-span-3 space-y-3">
            {/* Tool Switcher */}
            <div className="rounded-xl border border-slate-800 bg-[#0d121c] p-3 space-y-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Composer Tools
              </h2>
              <div className="grid grid-cols-2 gap-1.5 text-xs">
                {(
                  [
                    { id: 'select', label: 'Select / Move', icon: MousePointer2 },
                    { id: 'paint_terrain', label: 'Paint Tile', icon: Paintbrush },
                    { id: 'erase_terrain', label: 'Erase Tile', icon: Eraser },
                    { id: 'rect_fill', label: 'Rect Fill', icon: PaintBucket },
                    { id: 'place_object', label: 'Place Object', icon: Box },
                    { id: 'place_structure', label: 'Place Struct', icon: Building2 },
                    { id: 'paint_collision', label: 'Collision', icon: ShieldCheck },
                    { id: 'depth_preview', label: 'Depth Actor', icon: UserCheck },
                    { id: 'pan', label: 'Pan Map', icon: Hand },
                  ] as const
                ).map((tool) => {
                  const Icon = tool.icon;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={() => {
                        setActiveTool(tool.id);
                        if (tool.id === 'depth_preview') setDepthPreviewEnabled(true);
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left font-medium transition-colors ${
                        activeTool === tool.id
                          ? 'bg-indigo-600 text-white'
                          : 'border border-slate-800 bg-slate-900/80 text-slate-300 hover:text-white'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{tool.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Terrain Layers */}
            <div className="rounded-xl border border-slate-800 bg-[#0d121c] p-3 space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <Layers className="h-3.5 w-3.5" />
                  <span>Terrain Layers</span>
                </h2>
              </div>
              <div className="space-y-1">
                {draft.terrainLayers.map((layer) => (
                  <div
                    key={layer.layerId}
                    className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs ${
                      activeLayerId === layer.layerId
                        ? 'border-indigo-500/60 bg-indigo-950/30 text-white'
                        : 'border-slate-800 bg-slate-900/60 text-slate-300'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveLayerId(layer.layerId)}
                      className="flex-1 text-left truncate font-medium"
                    >
                      {layer.name}{' '}
                      <span className="font-mono text-[10px] text-slate-400">
                        ({Object.keys(layer.cells).length})
                      </span>
                    </button>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label={`Toggle ${layer.name} visibility`}
                        onClick={() =>
                          commitDraft((c) => toggleTerrainLayerVisibility(c, layer.layerId))
                        }
                        className="p-1 text-slate-400 hover:text-white"
                      >
                        {layer.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        aria-label={`Toggle ${layer.name} lock`}
                        onClick={() =>
                          commitDraft((c) => toggleTerrainLayerLock(c, layer.layerId))
                        }
                        className="p-1 text-slate-400 hover:text-white"
                      >
                        {layer.locked ? (
                          <Lock className="h-3.5 w-3.5 text-amber-400" />
                        ) : (
                          <Unlock className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Active Tool Palette */}
            <div className="rounded-xl border border-slate-800 bg-[#0d121c] p-3 space-y-2.5 text-xs">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Active Palette
              </h2>

              {(activeTool === 'paint_terrain' ||
                activeTool === 'rect_fill' ||
                activeTool === 'erase_terrain') && (
                <div className="space-y-2">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      Stage A Terrain Set
                    </label>
                    <select
                      value={activeTerrainSet?.terrainSetId ?? ''}
                      onChange={(e) => setSelectedTerrainSetId(e.target.value)}
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white"
                    >
                      {terrainSets.length === 0 && (
                        <option value="">Homestead Blueprint Slots (Unbound)</option>
                      )}
                      {terrainSets.map((ts) => (
                        <option key={ts.terrainSetId} value={ts.terrainSetId}>
                          {ts.title} (Rev {ts.currentRevision})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Transition Role</label>
                    <select
                      value={selectedTransitionRole}
                      onChange={(e) => {
                        const nextRole = e.target.value as TerrainTransitionRole;
                        setSelectedTransitionRole(nextRole);
                        if (activeTerrainSetRev) {
                          const match = selectDeterministicTransitionTile(
                            activeTerrainSetRev,
                            nextRole,
                          );
                          if (match) setSelectedTileId(match.tileId);
                        }
                      }}
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white"
                    >
                      {TerrainTransitionRoleSchema.options.map((role) => (
                        <option key={role} value={role}>
                          {role}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Tile Brush</label>
                    <select
                      value={selectedTileId}
                      onChange={(e) => setSelectedTileId(e.target.value)}
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white"
                    >
                      {(activeTerrainSetRev && activeTerrainSetRev.tiles.length > 0
                        ? activeTerrainSetRev.tiles
                        : FALLBACK_HOMESTEAD_TILES
                      ).map((t) => (
                        <option key={t.tileId} value={t.tileId}>
                          {t.label} ({t.tileId})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {activeTool === 'place_object' && (
                <div className="space-y-1.5">
                  <label className="block text-[11px] text-slate-400">
                    Registered Environment Objects
                  </label>
                  <select
                    value={selectedObjectDefId}
                    onChange={(e) => setSelectedObjectDefId(e.target.value)}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white"
                  >
                    {objects.length === 0 && <option value="">No registered objects yet</option>}
                    {objects.map((o) => (
                      <option key={o.objectDefId} value={o.objectDefId}>
                        {o.title} ({o.category})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {activeTool === 'place_structure' && (
                <div className="space-y-1.5">
                  <label className="block text-[11px] text-slate-400">
                    Registered Modular Structures
                  </label>
                  <select
                    value={selectedStructureDefId}
                    onChange={(e) => setSelectedStructureDefId(e.target.value)}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white"
                  >
                    {structures.length === 0 && <option value="">No registered structures yet</option>}
                    {structures.map((s) => (
                      <option key={s.structureDefId} value={s.structureDefId}>
                        {s.title} ({s.category})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {activeTool === 'paint_collision' && (
                <div className="space-y-1.5">
                  <label className="block text-[11px] text-slate-400">Collision Override Mode</label>
                  <select
                    value={collisionBrushMode}
                    onChange={(e) =>
                      setCollisionBrushMode(e.target.value as MapCollisionModeValue | 'clear')
                    }
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white"
                  >
                    <option value="blocked">blocked</option>
                    <option value="walkable">walkable</option>
                    <option value="water">water</option>
                    <option value="bridge_deck_walkable">bridge_deck_walkable</option>
                    <option value="clear">Clear Cell Override</option>
                  </select>
                </div>
              )}

              <div className="pt-1 border-t border-slate-800/80 flex items-center justify-between">
                <span className="text-[11px] text-slate-400">Depth-Order Test Actor</span>
                <button
                  type="button"
                  onClick={() => setDepthPreviewEnabled((v) => !v)}
                  className={`rounded px-2 py-1 text-[11px] font-medium ${
                    depthPreviewEnabled
                      ? 'bg-sky-600 text-white'
                      : 'border border-slate-700 bg-slate-900 text-slate-300'
                  }`}
                >
                  {depthPreviewEnabled ? 'Shown' : 'Hidden'}
                </button>
              </div>
              {depthPreviewEnabled && (
                <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                  <label className="text-slate-400">
                    X
                    <input
                      type="number"
                      value={testActor.worldX}
                      onChange={(e) =>
                        setTestActor((p) => ({ ...p, worldX: Number(e.target.value) || 0 }))
                      }
                      className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-white font-mono"
                    />
                  </label>
                  <label className="text-slate-400">
                    Y
                    <input
                      type="number"
                      value={testActor.worldY}
                      onChange={(e) =>
                        setTestActor((p) => ({ ...p, worldY: Number(e.target.value) || 0 }))
                      }
                      className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-white font-mono"
                    />
                  </label>
                  <label className="text-slate-400">
                    Tier
                    <input
                      type="number"
                      value={testActor.elevationTier}
                      onChange={(e) =>
                        setTestActor((p) => ({
                          ...p,
                          elevationTier: Number.parseInt(e.target.value, 10) || 0,
                        }))
                      }
                      className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-white font-mono"
                    />
                  </label>
                </div>
              )}
            </div>
          </div>

          {/* Center Viewport */}
          <div className="xl:col-span-6">
            <MapComposerCanvas
              revision={draft}
              lookup={lookup}
              buffersBySha={buffersBySha}
              activeTool={activeTool}
              selectedInstanceId={selectedInstanceId}
              depthPreviewEnabled={depthPreviewEnabled}
              testActor={testActor}
              onMoveTestActor={(worldX, worldY) =>
                setTestActor((prev) => ({ ...prev, worldX, worldY }))
              }
              onPaintCell={(col, row) => {
                const cellPayload = buildCurrentCellPayload();
                commitDraft((cur) =>
                  paintTerrainCell(cur, {
                    layerId: activeLayerId,
                    col,
                    row,
                    cell: cellPayload,
                  }),
                );
              }}
              onEraseCell={(col, row) =>
                commitDraft((cur) => eraseTerrainCell(cur, activeLayerId, col, row))
              }
              onRectFill={(startCol, startRow, endCol, endRow) => {
                const cellPayload = buildCurrentCellPayload();
                commitDraft((cur) =>
                  paintTerrainRect(cur, {
                    layerId: activeLayerId,
                    startCol,
                    startRow,
                    endCol,
                    endRow,
                    cell: cellPayload,
                  }),
                );
              }}
              onPlaceAt={handlePlaceAt}
              onSelectInstanceAt={handleSelectInstanceAt}
              onMoveSelectedInstance={(worldX, worldY) => {
                if (!selectedInstanceId) return;
                if (selectedObject) {
                  commitDraft((cur) => moveObjectInstance(cur, selectedInstanceId, worldX, worldY));
                } else if (selectedStructure) {
                  commitDraft((cur) =>
                    moveStructureInstance(cur, selectedInstanceId, worldX, worldY),
                  );
                }
              }}
              onPaintCollisionCell={(col, row) => {
                if (collisionBrushMode === 'clear') {
                  commitDraft((cur) => clearCollisionCellOverride(cur, col, row));
                } else {
                  commitDraft((cur) =>
                    setCollisionCellOverride(cur, {
                      col,
                      row,
                      mode: collisionBrushMode,
                      elevationTier: collisionBrushMode === 'bridge_deck_walkable' ? 1 : 0,
                      notes: '',
                    }),
                  );
                }
              }}
            />
          </div>

          {/* Right Inspector: Instance, Elevation, Slots, Integrity */}
          <div className="xl:col-span-3 space-y-3">
            {/* Selected Object or Structure Inspector */}
            <div className="rounded-xl border border-slate-800 bg-[#0d121c] p-3 space-y-2.5 text-xs">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Instance Inspector
              </h2>

              {selectedObject ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white truncate">{selectedObject.label}</span>
                    <span className="font-mono text-[10px] text-slate-400">Object</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-slate-400">
                      World X
                      <input
                        type="number"
                        value={selectedObject.worldX}
                        onChange={(e) =>
                          commitDraft((c) =>
                            moveObjectInstance(
                              c,
                              selectedObject.instanceId,
                              Number(e.target.value) || 0,
                              selectedObject.worldY,
                            ),
                          )
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white font-mono"
                      />
                    </label>
                    <label className="text-slate-400">
                      World Y
                      <input
                        type="number"
                        value={selectedObject.worldY}
                        onChange={(e) =>
                          commitDraft((c) =>
                            moveObjectInstance(
                              c,
                              selectedObject.instanceId,
                              selectedObject.worldX,
                              Number(e.target.value) || 0,
                            ),
                          )
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white font-mono"
                      />
                    </label>
                    <label className="text-slate-400">
                      Scale
                      <input
                        type="number"
                        step="0.25"
                        min="0.25"
                        max="8"
                        value={selectedObject.scale}
                        onChange={(e) =>
                          commitDraft((c) =>
                            updateObjectInstance(c, selectedObject.instanceId, {
                              scale: Math.max(0.25, Number(e.target.value) || 1),
                            }),
                          )
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white font-mono"
                      />
                    </label>
                    <label className="text-slate-400">
                      Elevation Tier
                      <input
                        type="number"
                        value={selectedObject.elevationTier}
                        onChange={(e) =>
                          commitDraft((c) =>
                            updateObjectInstance(c, selectedObject.instanceId, {
                              elevationTier: Number.parseInt(e.target.value, 10) || 0,
                            }),
                          )
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white font-mono"
                      />
                    </label>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        const newId = `obj_dup_${Date.now().toString(36)}`;
                        commitDraft((c) =>
                          duplicateObjectInstance(c, selectedObject.instanceId, newId),
                        );
                        setSelectedInstanceId(newId);
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>Duplicate</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        commitDraft((c) => deleteObjectInstance(c, selectedObject.instanceId));
                        setSelectedInstanceId(null);
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded border border-rose-500/40 bg-rose-950/30 px-2 py-1.5 text-rose-200 hover:bg-rose-900/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              ) : selectedStructure ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white truncate">
                      {selectedStructure.label}
                    </span>
                    <span className="font-mono text-[10px] text-indigo-300">Modular Structure</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-slate-400">
                      World X
                      <input
                        type="number"
                        value={selectedStructure.worldX}
                        onChange={(e) =>
                          commitDraft((c) =>
                            moveStructureInstance(
                              c,
                              selectedStructure.instanceId,
                              Number(e.target.value) || 0,
                              selectedStructure.worldY,
                            ),
                          )
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white font-mono"
                      />
                    </label>
                    <label className="text-slate-400">
                      World Y
                      <input
                        type="number"
                        value={selectedStructure.worldY}
                        onChange={(e) =>
                          commitDraft((c) =>
                            moveStructureInstance(
                              c,
                              selectedStructure.instanceId,
                              selectedStructure.worldX,
                              Number(e.target.value) || 0,
                            ),
                          )
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white font-mono"
                      />
                    </label>
                    <label className="text-slate-400">
                      Elevation Tier
                      <input
                        type="number"
                        value={selectedStructure.elevationTier}
                        onChange={(e) =>
                          commitDraft((c) =>
                            updateStructureInstance(c, selectedStructure.instanceId, {
                              elevationTier: Number.parseInt(e.target.value, 10) || 0,
                            }),
                          )
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white font-mono"
                      />
                    </label>
                    <label className="flex items-center gap-1.5 text-slate-300 pt-4">
                      <input
                        type="checkbox"
                        checked={selectedStructure.snapToGrid}
                        onChange={(e) =>
                          commitDraft((c) =>
                            updateStructureInstance(c, selectedStructure.instanceId, {
                              snapToGrid: e.target.checked,
                            }),
                          )
                        }
                      />
                      <span>Snap Grid</span>
                    </label>
                  </div>

                  {/* Independent modular parts inspector */}
                  <div className="space-y-1 pt-1 border-t border-slate-800">
                    <span className="text-[11px] font-medium text-slate-400">
                      Independent Parts (Visibility Override)
                    </span>
                    <div className="max-h-36 overflow-y-auto space-y-1">
                      {(selectedStructure.structureRevisionId
                        ? lookup.structuresByRevisionId[selectedStructure.structureRevisionId]?.parts ??
                          []
                        : selectedStructure.blueprintFallback?.parts ?? []
                      ).map((part) => {
                        const ov = selectedStructure.partOverrides.find(
                          (o) => o.partId === part.partId,
                        );
                        const isVis = ov?.visible ?? part.visibleByDefault;
                        return (
                          <div
                            key={part.partId}
                            className="flex items-center justify-between rounded border border-slate-800 bg-slate-900/70 px-2 py-1 text-[11px]"
                          >
                            <span className="truncate text-slate-200">
                              {part.label}{' '}
                              <span className="text-slate-500 font-mono">({part.role})</span>
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                commitDraft((c) =>
                                  updateStructurePartOverride(c, selectedStructure.instanceId, {
                                    partId: part.partId,
                                    visible: !isVis,
                                    localDepthOffsetOverride: ov?.localDepthOffsetOverride ?? null,
                                    elevationTierOffsetOverride:
                                      ov?.elevationTierOffsetOverride ?? null,
                                    collisionOverride: ov?.collisionOverride ?? null,
                                  }),
                                )
                              }
                              className="text-slate-300 hover:text-white"
                            >
                              {isVis ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        const newId = `str_dup_${Date.now().toString(36)}`;
                        commitDraft((c) =>
                          duplicateStructureInstance(c, selectedStructure.instanceId, newId),
                        );
                        setSelectedInstanceId(newId);
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>Duplicate</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        commitDraft((c) =>
                          deleteStructureInstance(c, selectedStructure.instanceId),
                        );
                        setSelectedInstanceId(null);
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded border border-rose-500/40 bg-rose-950/30 px-2 py-1.5 text-rose-200 hover:bg-rose-900/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">
                  Use <strong className="text-slate-200">Select / Move</strong> and click an object
                  or modular structure on the map to inspect or edit its coordinates, scale,
                  elevation, or modular part visibility.
                </p>
              )}

              <div className="pt-2 border-t border-slate-800/80 grid grid-cols-3 gap-2 text-[11px] font-mono text-slate-300">
                <div>Objects: {draft.placedObjects.length}</div>
                <div>Structs: {draft.placedStructures.length}</div>
                <div>Pins: {draft.dependencyPins.length}</div>
              </div>
            </div>

            {/* Dependency Integrity Report */}
            {integrityReport && (
              <div
                className={`rounded-xl border p-3 space-y-2 text-xs ${
                  integrityReport.valid
                    ? 'border-emerald-500/30 bg-emerald-950/15'
                    : 'border-rose-500/40 bg-rose-950/20'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold flex items-center gap-1.5 text-white">
                    {integrityReport.valid ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-rose-400" />
                    )}
                    <span>Dependency Integrity</span>
                  </span>
                  <span className="font-mono text-[11px] text-slate-300">
                    {integrityReport.valid ? 'VALID' : `${integrityReport.dependencyErrors.length} ERRORS`}
                  </span>
                </div>
                {integrityReport.dependencyErrors.map((err, idx) => (
                  <p key={idx} className="text-[11px] text-rose-200">
                    • {err.message}
                  </p>
                ))}
                {integrityReport.consistencyWarnings.map((w, idx) => (
                  <p key={idx} className="text-[11px] text-amber-200">
                    • {w.message}
                  </p>
                ))}
              </div>
            )}

            {/* Missing Production Artwork Slots & Stage A Binding */}
            <div className="rounded-xl border border-slate-800 bg-[#0d121c] p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Production Artwork Slots
                </h2>
                <span className="font-mono text-[11px] text-amber-300">
                  {draft.missingAssetSlots.filter((s) => !s.boundDefinitionId).length} unbound
                </span>
              </div>

              {draft.missingAssetSlots.length === 0 ? (
                <p className="text-[11px] text-slate-400">
                  No production asset slots defined on this map.
                </p>
              ) : (
                <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
                  {draft.missingAssetSlots.map((slot) => {
                    const candidateDefs =
                      slot.role === 'terrain_set'
                        ? terrainSets.map((t) => ({ id: t.terrainSetId, title: t.title }))
                        : slot.role === 'environment_object'
                          ? objects.map((o) => ({ id: o.objectDefId, title: o.title }))
                          : structures.map((s) => ({ id: s.structureDefId, title: s.title }));

                    return (
                      <div
                        key={slot.slotId}
                        className="rounded-lg border border-slate-800 bg-slate-900/70 p-2 space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-medium text-slate-100">{slot.title}</div>
                            <div className="font-mono text-[10px] text-slate-400">
                              {slot.slotId} · {slot.expectedDimensions.width}×
                              {slot.expectedDimensions.height}px
                            </div>
                          </div>
                          {slot.boundDefinitionId ? (
                            <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300">
                              BOUND
                            </span>
                          ) : (
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-mono text-amber-300">
                              MISSING PNG
                            </span>
                          )}
                        </div>
                        {!slot.boundDefinitionId && (
                          <div className="flex items-center gap-1.5">
                            <select
                              value={slotBindingsDraft[slot.slotId] ?? ''}
                              onChange={(e) =>
                                setSlotBindingsDraft((prev) => ({
                                  ...prev,
                                  [slot.slotId]: e.target.value,
                                }))
                              }
                              className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-white"
                            >
                              <option value="">
                                {candidateDefs.length === 0
                                  ? `No Stage A ${slot.role} registered`
                                  : `Select Stage A ${slot.role}...`}
                              </option>
                              {candidateDefs.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.title}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={
                                busyAction !== null || !slotBindingsDraft[slot.slotId]
                              }
                              onClick={() => void bindAssetSlot(slot.slotId, slot.role)}
                              className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                            >
                              <Link2 className="h-3 w-3" />
                              <span>Bind</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
