import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Brush, CheckCircle2, FolderPlus, Layers } from 'lucide-react';
import {
  type ArtworkCatalogItem,
  type ArtworkCategory,
} from '../../artwork-studio/index.ts';
import type { AlphaProfile, AssetKind } from '../../contracts/common.ts';
import {
  type LayerProjectRecord,
  type LayerReconstructionStatus,
  type StudioLayerRecord,
  type TechnicalLayerType,
  reorderLayersBySequence,
  sortLayersForDirection,
} from '../../layer-studio/index.ts';
import {
  type PixelBuffer,
  type PixelEditorSavePayload,
  type PixelRect,
  decodePngBlobToPixelBuffer,
  uint8ArrayToBase64,
} from '../../pixel-editor/index.ts';
import { PixelEditor } from '../PixelEditor.tsx';
import type { CatalogResponsePayload } from '../artwork-studio/types.ts';
import { LayerCompositionCanvas } from './LayerCompositionCanvas.tsx';
import { LayerInspectorPanel } from './LayerInspectorPanel.tsx';
import { LayerListPanel } from './LayerListPanel.tsx';
import { LayerQAPanel } from './LayerQAPanel.tsx';

interface ApiErrorPayload {
  ok: false;
  error?: { code?: string; message?: string };
}

async function readJsonSafely<T>(res: Response): Promise<T | ApiErrorPayload> {
  const text = await res.text();
  if (!text) {
    return {
      ok: false,
      error: { message: `HTTP ${res.status} (${res.statusText || 'Error'})` },
    };
  }
  try {
    return JSON.parse(text) as T | ApiErrorPayload;
  } catch {
    return {
      ok: false,
      error: { message: text.slice(0, 200) },
    };
  }
}

export interface LayerStudioProps {
  initialSourceRequest?: { assetId: string; versionId?: string; nonce: number } | null;
  libraryRefreshSignal?: number;
  onLibraryMutated?: () => void;
}

interface ActiveLayerEditorSession {
  sessionId: string;
  projectId: string;
  layer: StudioLayerRecord;
  width: number;
  height: number;
  initialPixels: Uint8ClampedArray;
  reconstructionMode: boolean;
}

export function LayerStudio({
  initialSourceRequest,
  libraryRefreshSignal = 0,
  onLibraryMutated,
}: LayerStudioProps) {
  const [projects, setProjects] = useState<LayerProjectRecord[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [selectionRect, setSelectionRect] = useState<PixelRect | null>(null);

  const [catalogItems, setCatalogItems] = useState<ArtworkCatalogItem[]>([]);
  const [categories, setCategories] = useState<ArtworkCategory[]>([]);
  const [buffersBySha, setBuffersBySha] = useState<Record<string, PixelBuffer>>({});

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create Project modal panel
  const [showNewProjectPanel, setShowNewProjectPanel] = useState(false);
  const [newProjMode, setNewProjMode] = useState<'from_library' | 'blank'>('from_library');
  const [newProjAssetId, setNewProjAssetId] = useState('');
  const [newProjTitle, setNewProjTitle] = useState('');
  const [newProjWidth, setNewProjWidth] = useState('64');
  const [newProjHeight, setNewProjHeight] = useState('64');
  const [newProjDirPreset, setNewProjDirPreset] = useState<'none' | 'four' | 'eight'>('none');

  // Save Composite modal panel
  const [showCompositeModal, setShowCompositeModal] = useState(false);
  const [compositeSlug, setCompositeSlug] = useState('');
  const [compositeDisplayName, setCompositeDisplayName] = useState('');
  const [compositeCategory, setCompositeCategory] = useState('props_and_objects');
  const [compositeKind, setCompositeKind] = useState<AssetKind>('prop');

  // Pixel Editor sub-session for single-layer / reconstruction editing
  const [editorSession, setEditorSession] = useState<ActiveLayerEditorSession | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [pendingSwitchAction, setPendingSwitchAction] = useState<{
    label: string;
    run: () => void;
  } | null>(null);

  const activeProject = useMemo(
    () => projects.find((p) => p.projectId === activeProjectId) ?? projects[0] ?? null,
    [projects, activeProjectId],
  );

  const selectedLayer = useMemo(() => {
    if (!activeProject) return null;
    return (
      activeProject.layers.find((l) => l.layerId === selectedLayerId) ??
      activeProject.layers[0] ??
      null
    );
  }, [activeProject, selectedLayerId]);

  const loadWorkspaceData = useCallback(async (preferProjectId?: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const [projRes, catRes] = await Promise.all([
        fetch('/api/layer-studio/projects'),
        fetch('/api/library/artwork/catalog'),
      ]);
      const projPayload = await readJsonSafely<{ ok: true; projects: LayerProjectRecord[] }>(projRes);
      const catPayload = await readJsonSafely<CatalogResponsePayload>(catRes);

      if (!projRes.ok || !projPayload.ok) {
        setError(
          !projPayload.ok && projPayload.error?.message
            ? projPayload.error.message
            : 'Unable to load Layer Studio projects.',
        );
      } else {
        setProjects(projPayload.projects);
        setActiveProjectId((prev) => {
          if (
            preferProjectId &&
            projPayload.projects.some((p) => p.projectId === preferProjectId)
          ) {
            return preferProjectId;
          }
          if (prev && projPayload.projects.some((p) => p.projectId === prev)) {
            return prev;
          }
          return projPayload.projects[0]?.projectId ?? null;
        });
      }

      if (catRes.ok && catPayload.ok) {
        setCatalogItems(catPayload.items);
        setCategories(catPayload.categories);
        setNewProjAssetId((prev) => prev || catPayload.items[0]?.asset.assetId || '');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error loading Layer Studio.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData, libraryRefreshSignal]);

  // Keep selectedLayerId valid whenever active project changes
  useEffect(() => {
    if (!activeProject) {
      setSelectedLayerId(null);
      return;
    }
    if (!selectedLayerId || !activeProject.layers.some((l) => l.layerId === selectedLayerId)) {
      setSelectedLayerId(activeProject.layers[0]?.layerId ?? null);
    }
  }, [activeProject, selectedLayerId]);

  // Handle direct "Separate in Layer Studio" handoff from Artwork Studio
  useEffect(() => {
    if (!initialSourceRequest) return;
    let cancelled = false;
    (async () => {
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const res = await fetch('/api/layer-studio/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceAssetId: initialSourceRequest.assetId,
            sourceVersionId: initialSourceRequest.versionId,
          }),
        });
        const payload = await readJsonSafely<{ ok: true; project: LayerProjectRecord }>(res);
        if (cancelled) return;
        if (!res.ok || !payload.ok) {
          setError(
            !payload.ok && payload.error?.message
              ? payload.error.message
              : 'Unable to open asset in Layer Studio.',
          );
          return;
        }
        setProjects((prev) => [payload.project, ...prev]);
        setActiveProjectId(payload.project.projectId);
        setSelectedLayerId(payload.project.layers[0]?.layerId ?? null);
        setSelectionRect(null);
        setNotice(
          `Seeded Layer Project "${payload.project.title}" from Library asset without modifying the original source.`,
        );
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to seed Layer Studio project.');
        }
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialSourceRequest]);

  // Decode working PNG blobs referenced by active project layers
  useEffect(() => {
    if (!activeProject) return;
    const missingShas = Array.from(
      new Set(
        activeProject.layers
          .map((l) => l.workingBlobSha256)
          .filter((sha): sha is string => Boolean(sha) && !buffersBySha[sha!]),
      ),
    );
    if (missingShas.length === 0) return;

    let cancelled = false;
    (async () => {
      const loaded: Record<string, PixelBuffer> = {};
      for (const sha of missingShas) {
        try {
          const res = await fetch(`/api/library/blobs/${encodeURIComponent(sha)}`);
          if (!res.ok) continue;
          const blob = await res.blob();
          loaded[sha] = await decodePngBlobToPixelBuffer(blob);
        } catch {
          // Ignore individual decode failure; QA panel reports corrupt/missing blobs
        }
      }
      if (!cancelled && Object.keys(loaded).length > 0) {
        setBuffersBySha((prev) => ({ ...prev, ...loaded }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeProject, buffersBySha]);

  const guardUnsavedEditor = (label: string, action: () => void) => {
    if (editorSession && editorDirty) {
      setPendingSwitchAction({ label, run: action });
      return;
    }
    action();
  };

  const replaceProjectInState = (updated: LayerProjectRecord) => {
    setProjects((prev) => {
      const exists = prev.some((p) => p.projectId === updated.projectId);
      return exists
        ? prev.map((p) => (p.projectId === updated.projectId ? updated : p))
        : [updated, ...prev];
    });
  };

  const patchActiveProject = async (patch: {
    title?: string;
    activeDirectionKey?: string;
    declaredDirections?: string[];
    editorialStatus?: 'PENDING' | 'APPROVED' | 'REJECTED';
    qaConfig?: LayerProjectRecord['qaConfig'];
    layers?: StudioLayerRecord[];
  }) => {
    if (!activeProject) return;
    setError(null);
    try {
      const res = await fetch(
        `/api/layer-studio/projects/${encodeURIComponent(activeProject.projectId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        },
      );
      const payload = await readJsonSafely<{ ok: true; project: LayerProjectRecord }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to save Layer Studio project changes.',
        );
        return;
      }
      replaceProjectInState(payload.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error updating Layer Studio project.');
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);

    const declaredDirections =
      newProjDirPreset === 'four'
        ? ['NONE', 'S', 'W', 'N', 'E']
        : newProjDirPreset === 'eight'
          ? ['NONE', 'S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE']
          : ['NONE'];

    try {
      const res = await fetch('/api/layer-studio/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          newProjMode === 'from_library'
            ? {
                title: newProjTitle.trim() || undefined,
                sourceAssetId: newProjAssetId,
                declaredDirections,
              }
            : {
                title: newProjTitle.trim() || undefined,
                width: Number.parseInt(newProjWidth, 10) || 64,
                height: Number.parseInt(newProjHeight, 10) || 64,
                declaredDirections,
              },
        ),
      });
      const payload = await readJsonSafely<{ ok: true; project: LayerProjectRecord }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to create Layer Studio project.',
        );
        return;
      }
      replaceProjectInState(payload.project);
      setActiveProjectId(payload.project.projectId);
      setSelectedLayerId(payload.project.layers[0]?.layerId ?? null);
      setSelectionRect(null);
      setShowNewProjectPanel(false);
      setNewProjTitle('');
      setNotice(`Created Layer Studio project "${payload.project.title}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error creating Layer Project.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateManualLayer = async (input: {
    name: string;
    logicalCategory: string;
    technicalLayerType: TechnicalLayerType;
    width?: number;
    height?: number;
    alphaProfile: AlphaProfile;
    reconstructionStatus: LayerReconstructionStatus;
  }): Promise<boolean> => {
    if (!activeProject) return false;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/layer-studio/projects/${encodeURIComponent(activeProject.projectId)}/layers`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        },
      );
      const payload = await readJsonSafely<{
        ok: true;
        project: LayerProjectRecord;
        layer: StudioLayerRecord;
      }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message ? payload.error.message : 'Unable to create layer.',
        );
        return false;
      }
      replaceProjectInState(payload.project);
      setSelectedLayerId(payload.layer.layerId);
      setNotice(`Added working layer "${payload.layer.name}".`);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error creating layer.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleExtractSelection = async (input: {
    sourceLayerId: string;
    rect: PixelRect;
    newLayerName: string;
    logicalCategory: string;
    clearFromSourceLayer: boolean;
    createUnderlayReconstructionLayer: boolean;
  }): Promise<boolean> => {
    if (!activeProject) return false;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/layer-studio/projects/${encodeURIComponent(activeProject.projectId)}/layers/extract`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        },
      );
      const payload = await readJsonSafely<{
        ok: true;
        project: LayerProjectRecord;
        extractedLayer: StudioLayerRecord;
        reconstructionLayer: StudioLayerRecord | null;
      }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message ? payload.error.message : 'Extraction failed.',
        );
        return false;
      }
      replaceProjectInState(payload.project);
      setSelectedLayerId(payload.extractedLayer.layerId);
      setNotice(
        payload.reconstructionLayer
          ? `Extracted "${payload.extractedLayer.name}" and added underlay reconstruction layer "${payload.reconstructionLayer.name}".`
          : `Extracted region into working layer "${payload.extractedLayer.name}".`,
      );
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error extracting region.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleMaskOperation = async (
    layerId: string,
    rect: PixelRect,
    mode: 'keep_inside' | 'clear_inside',
  ) => {
    if (!activeProject) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/layer-studio/projects/${encodeURIComponent(activeProject.projectId)}/layers/${encodeURIComponent(layerId)}/mask-op`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rect, mode }),
        },
      );
      const payload = await readJsonSafely<{ ok: true; project: LayerProjectRecord }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to apply mask operation.',
        );
        return;
      }
      replaceProjectInState(payload.project);
      setNotice(
        mode === 'keep_inside'
          ? 'Isolated selected region on working layer.'
          : 'Erased selected region on working layer.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error applying mask.');
    } finally {
      setBusy(false);
    }
  };

  const handleDuplicateLayer = async (layerId: string) => {
    if (!activeProject) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/layer-studio/projects/${encodeURIComponent(activeProject.projectId)}/layers/${encodeURIComponent(layerId)}/duplicate`,
        { method: 'POST' },
      );
      const payload = await readJsonSafely<{
        ok: true;
        project: LayerProjectRecord;
        layer: StudioLayerRecord;
      }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message ? payload.error.message : 'Duplicate failed.',
        );
        return;
      }
      replaceProjectInState(payload.project);
      setSelectedLayerId(payload.layer.layerId);
      setNotice(`Duplicated layer "${payload.layer.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error duplicating layer.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteWorkingLayer = async (layerId: string) => {
    if (!activeProject) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/layer-studio/projects/${encodeURIComponent(activeProject.projectId)}/layers/${encodeURIComponent(layerId)}`,
        { method: 'DELETE' },
      );
      const payload = await readJsonSafely<{ ok: true; project: LayerProjectRecord }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to remove working layer.',
        );
        return;
      }
      replaceProjectInState(payload.project);
      setNotice('Removed layer from working project (persisted Library assets remain intact).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error removing working layer.');
    } finally {
      setBusy(false);
    }
  };

  const handleMoveLayerZ = (layerId: string, direction: 'up' | 'down') => {
    if (!activeProject) return;
    const dirKey = activeProject.activeDirectionKey || 'NONE';
    const sorted = sortLayersForDirection(activeProject.layers, dirKey);
    const idx = sorted.findIndex((l) => l.layerId === layerId);
    if (idx === -1) return;
    const targetIdx = direction === 'up' ? idx + 1 : idx - 1;
    if (targetIdx < 0 || targetIdx >= sorted.length) return;

    const swapped = [...sorted];
    const [moved] = swapped.splice(idx, 1);
    swapped.splice(targetIdx, 0, moved);
    const nowIso = new Date().toISOString();

    if (dirKey !== 'NONE') {
      // Update directional Z overrides cleanly when inspecting a specific direction
      const zMap = new Map<string, number>();
      swapped.forEach((l, orderIdx) => {
        zMap.set(l.layerId, orderIdx * 10);
      });
      const nextLayers = activeProject.layers.map((l) => ({
        ...l,
        directionalZOverrides: {
          ...l.directionalZOverrides,
          [dirKey]: zMap.get(l.layerId) ?? l.zOrder,
        },
        updatedAt: nowIso,
      }));
      void patchActiveProject({ layers: nextLayers });
      return;
    }

    const reordered = reorderLayersBySequence(
      activeProject.layers,
      swapped.map((l) => l.layerId),
      nowIso,
    );
    void patchActiveProject({ layers: reordered });
  };

  const handleEditLayerInPixelEditor = async (layerId: string, reconstructionMode = false) => {
    if (!activeProject) return;
    const layer = activeProject.layers.find((l) => l.layerId === layerId);
    if (!layer || !layer.workingBlobSha256) return;

    setEditorError(null);
    setError(null);
    let buffer = buffersBySha[layer.workingBlobSha256];
    if (!buffer) {
      try {
        const res = await fetch(
          `/api/library/blobs/${encodeURIComponent(layer.workingBlobSha256)}`,
        );
        if (!res.ok) {
          setError('Unable to decode layer PNG for Pixel Editor.');
          return;
        }
        buffer = await decodePngBlobToPixelBuffer(await res.blob());
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to decode layer PNG.');
        return;
      }
    }

    setEditorDirty(false);
    setEditorSession({
      sessionId: crypto.randomUUID(),
      projectId: activeProject.projectId,
      layer,
      width: buffer.width,
      height: buffer.height,
      initialPixels: buffer.data,
      reconstructionMode,
    });
  };

  const handleSaveLayerPixelsFromEditor = async (
    payload: PixelEditorSavePayload,
  ): Promise<boolean> => {
    if (!editorSession) return false;
    setEditorSaving(true);
    setEditorError(null);
    try {
      const pngBase64 = uint8ArrayToBase64(payload.pngBytes);
      const res = await fetch(
        `/api/layer-studio/projects/${encodeURIComponent(editorSession.projectId)}/layers/${encodeURIComponent(editorSession.layer.layerId)}/pixels`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pngBase64,
            alphaProfile: payload.effectiveAlphaProfile,
            derivationOperation: editorSession.reconstructionMode
              ? 'occluded_reconstruction'
              : 'pixel_edit',
            reconstructionStatus: editorSession.reconstructionMode
              ? 'reconstructed'
              : undefined,
            notes: payload.notes,
          }),
        },
      );
      const result = await readJsonSafely<{
        ok: true;
        project: LayerProjectRecord;
        layer: StudioLayerRecord;
      }>(res);
      if (!res.ok || !result.ok) {
        setEditorError(
          !result.ok && result.error?.message
            ? result.error.message
            : 'Failed to save layer pixel changes.',
        );
        return false;
      }

      replaceProjectInState(result.project);
      setEditorSession((prev) =>
        prev ? { ...prev, layer: result.layer } : null,
      );
      setEditorDirty(false);
      setNotice(
        `Updated working pixels for "${result.layer.name}" (${result.layer.provenance.derivationOperation}) as DERIVED_LAYER.`,
      );
      return true;
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Network error saving layer pixels.');
      return false;
    } finally {
      setEditorSaving(false);
    }
  };

  const handleSaveLayerToLibrary = async (
    layerId: string,
    options: {
      slug?: string;
      displayName?: string;
      assetKind?: AssetKind;
      logicalCategory?: string;
      saveMode?: 'auto' | 'new_asset' | 'append_version';
    } = {},
  ) => {
    if (!activeProject) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/layer-studio/projects/${encodeURIComponent(activeProject.projectId)}/layers/${encodeURIComponent(layerId)}/save-to-library`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(options),
        },
      );
      const payload = await readJsonSafely<{
        ok: true;
        asset: { assetId: string; slug: string };
        version: { versionId: string; semver: string };
        project: LayerProjectRecord;
      }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to save layer to Library.',
        );
        return;
      }
      replaceProjectInState(payload.project);
      setNotice(
        `Saved layer as immutable Library asset "${payload.asset.slug}" v${payload.version.semver} (DERIVED_LAYER).`,
      );
      onLibraryMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error saving layer to Library.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunQA = async () => {
    if (!activeProject) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/layer-studio/projects/${encodeURIComponent(activeProject.projectId)}/qa`,
        { method: 'POST' },
      );
      const payload = await readJsonSafely<{ ok: true; project: LayerProjectRecord }>(res);
      if (!res.ok || !payload.ok) {
        setError(!payload.ok && payload.error?.message ? payload.error.message : 'Layer QA failed.');
        return;
      }
      replaceProjectInState(payload.project);
      setNotice(
        `Layer QA finished: ${payload.project.qaReport?.overallStatus ?? 'DONE'} (editorial approval remains independent).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error running Layer QA.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveComposite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/layer-studio/projects/${encodeURIComponent(activeProject.projectId)}/save-composite`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: compositeSlug.trim() || `composite-${activeProject.projectId.slice(-6)}`,
            displayName: compositeDisplayName.trim() || `${activeProject.title} Composite`,
            assetKind: compositeKind,
            logicalCategory: compositeCategory,
            directionKey: activeProject.activeDirectionKey,
          }),
        },
      );
      const payload = await readJsonSafely<{
        ok: true;
        asset: { slug: string };
        version: { semver: string };
      }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to save flattened composite.',
        );
        return;
      }
      setShowCompositeModal(false);
      setCompositeSlug('');
      setCompositeDisplayName('');
      setNotice(
        `Saved flattened composite "${payload.asset.slug}" v${payload.version.semver} (CANONICAL_ARTWORK) to Library.`,
      );
      onLibraryMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error saving composite.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Studio Overview Strip */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-slate-400">
            Universal RPG Asset Library · Artwork-Independent Layer Separation & Reconstruction
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white text-balance">
            Artwork Layer Studio
          </h1>
          <p className="text-sm text-slate-300 max-w-2xl">
            Separate existing RPG artwork into independently editable layers, extract arbitrary
            regions, reconstruct occluded surfaces manually, inspect directional stacking order, and
            save derived layers with immutable Library provenance.
          </p>
        </div>

        <button
          type="button"
          onClick={() =>
            guardUnsavedEditor('create a new Layer Studio project', () => {
              setEditorSession(null);
              setEditorDirty(false);
              setShowNewProjectPanel((v) => !v);
            })
          }
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap"
        >
          <FolderPlus className="h-3.5 w-3.5" />
          <span>New Layer Project</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-200"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-950/30 px-4 py-3 text-xs text-emerald-200"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-400" />
          <span>{notice}</span>
        </div>
      )}

      {pendingSwitchAction && (
        <div
          role="alertdialog"
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-amber-500/50 bg-amber-950/35 px-5 py-3.5 text-xs text-amber-100"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
            <span>
              You have unsaved Pixel Editor changes on the current layer. Discard them to{' '}
              <strong>{pendingSwitchAction.label}</strong>?
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPendingSwitchAction(null)}
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800"
            >
              Keep Editing
            </button>
            <button
              type="button"
              onClick={() => {
                const fn = pendingSwitchAction.run;
                setPendingSwitchAction(null);
                setEditorDirty(false);
                fn();
              }}
              className="rounded-md bg-amber-600 px-3 py-1.5 font-medium text-white hover:bg-amber-500"
            >
              Discard & Continue
            </button>
          </div>
        </div>
      )}

      {/* New Layer Project Drawer */}
      {showNewProjectPanel && (
        <form
          onSubmit={(e) => void handleCreateProject(e)}
          className="rounded-xl border border-slate-800 bg-[#111723] p-5 space-y-4 text-xs"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <h2 className="text-sm font-semibold text-white">Create Layer Studio Project</h2>
            <button
              type="button"
              onClick={() => setShowNewProjectPanel(false)}
              className="text-slate-400 hover:text-white"
            >
              Close
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setNewProjMode('from_library')}
              className={`rounded-md px-3 py-1.5 font-medium ${
                newProjMode === 'from_library'
                  ? 'bg-indigo-600 text-white'
                  : 'border border-slate-700 bg-slate-900 text-slate-300'
              }`}
            >
              Seed From Library Artwork (Non-Destructive)
            </button>
            <button
              type="button"
              onClick={() => setNewProjMode('blank')}
              className={`rounded-md px-3 py-1.5 font-medium ${
                newProjMode === 'blank'
                  ? 'bg-indigo-600 text-white'
                  : 'border border-slate-700 bg-slate-900 text-slate-300'
              }`}
            >
              Blank Layered Canvas
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="text-slate-400">Project Title</span>
              <input
                type="text"
                value={newProjTitle}
                onChange={(e) => setNewProjTitle(e.target.value)}
                placeholder="Optional custom title"
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
              />
            </label>

            {newProjMode === 'from_library' ? (
              <label className="space-y-1">
                <span className="text-slate-400">Source Library Asset</span>
                <select
                  value={newProjAssetId}
                  onChange={(e) => setNewProjAssetId(e.target.value)}
                  className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                >
                  {catalogItems.map((item) => (
                    <option key={item.asset.assetId} value={item.asset.assetId}>
                      {item.metadata.displayName} ({item.asset.slug})
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-slate-400">Width (px)</span>
                  <input
                    type="number"
                    min={1}
                    max={2048}
                    value={newProjWidth}
                    onChange={(e) => setNewProjWidth(e.target.value)}
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-400">Height (px)</span>
                  <input
                    type="number"
                    min={1}
                    max={2048}
                    value={newProjHeight}
                    onChange={(e) => setNewProjHeight(e.target.value)}
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-white"
                  />
                </label>
              </div>
            )}

            <label className="space-y-1">
              <span className="text-slate-400">Direction Context Preset</span>
              <select
                value={newProjDirPreset}
                onChange={(e) => setNewProjDirPreset(e.target.value as 'none' | 'four' | 'eight')}
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
              >
                <option value="none">Static / Directionless (NONE)</option>
                <option value="four">4-Direction (S, W, N, E)</option>
                <option value="eight">8-Direction (S, SW, W, NW, N, NE, E, SE)</option>
              </select>
            </label>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNewProjectPanel(false)}
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || (newProjMode === 'from_library' && !newProjAssetId)}
              className="rounded-md bg-indigo-600 px-4 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              Create Project
            </button>
          </div>
        </form>
      )}

      {/* Save Composite Modal Drawer */}
      {showCompositeModal && activeProject && (
        <form
          onSubmit={(e) => void handleSaveComposite(e)}
          className="rounded-xl border border-indigo-500/40 bg-[#111723] p-5 space-y-3 text-xs"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
            <h2 className="text-sm font-semibold text-white">
              Save Flattened Composite to Library (CANONICAL_ARTWORK)
            </h2>
            <button
              type="button"
              onClick={() => setShowCompositeModal(false)}
              className="text-slate-400 hover:text-white"
            >
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <input
              type="text"
              required
              value={compositeDisplayName}
              onChange={(e) => setCompositeDisplayName(e.target.value)}
              placeholder="Display Name"
              className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
            />
            <input
              type="text"
              required
              value={compositeSlug}
              onChange={(e) => setCompositeSlug(e.target.value)}
              placeholder="Slug (e.g. knight-composite-v1)"
              className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-white"
            />
            <select
              value={compositeCategory}
              onChange={(e) => setCompositeCategory(e.target.value)}
              className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            <select
              value={compositeKind}
              onChange={(e) => setCompositeKind(e.target.value as AssetKind)}
              className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
            >
              <option value="prop">prop</option>
              <option value="character_body">character_body</option>
              <option value="npc">npc</option>
              <option value="monster">monster</option>
              <option value="equipment">equipment</option>
              <option value="terrain_tile">terrain_tile</option>
              <option value="vfx">vfx</option>
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCompositeModal(false)}
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-md bg-indigo-600 px-4 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              Save Composite Snapshot
            </button>
          </div>
        </form>
      )}

      {/* Main Split Workspace */}
      {loading ? (
        <div className="rounded-xl border border-slate-800 bg-[#111723] p-8 space-y-4 animate-pulse">
          <div className="h-5 w-52 rounded bg-slate-800" />
          <div className="h-72 w-full rounded bg-slate-800/70" />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[330px_minmax(0,1fr)] gap-6 items-start">
          <LayerListPanel
            projects={projects}
            activeProject={activeProject}
            selectedLayerId={selectedLayer?.layerId ?? null}
            categories={categories}
            busy={busy}
            onSelectProject={(projectId) =>
              guardUnsavedEditor('switch Layer Studio projects', () => {
                setEditorSession(null);
                setEditorDirty(false);
                setActiveProjectId(projectId);
                setSelectionRect(null);
              })
            }
            onOpenNewProjectModal={() =>
              guardUnsavedEditor('create a new Layer Studio project', () => {
                setEditorSession(null);
                setEditorDirty(false);
                setShowNewProjectPanel(true);
              })
            }
            onSelectLayer={(layerId) =>
              guardUnsavedEditor('switch active layer', () => {
                setEditorSession(null);
                setEditorDirty(false);
                setSelectedLayerId(layerId);
              })
            }
            onCreateLayer={handleCreateManualLayer}
            onToggleVisibility={(layerId) => {
              if (!activeProject) return;
              const nowIso = new Date().toISOString();
              void patchActiveProject({
                layers: activeProject.layers.map((l) =>
                  l.layerId === layerId ? { ...l, visible: !l.visible, updatedAt: nowIso } : l,
                ),
              });
            }}
            onMoveLayerZ={handleMoveLayerZ}
            onDuplicateLayer={(layerId) => void handleDuplicateLayer(layerId)}
            onEditLayerInPixelEditor={(layerId) =>
              guardUnsavedEditor('open another layer in Pixel Editor', () => {
                void handleEditLayerInPixelEditor(layerId, false);
              })
            }
            onSaveLayerToLibrary={(layerId) => void handleSaveLayerToLibrary(layerId)}
            onDeleteWorkingLayer={(layerId) => void handleDeleteWorkingLayer(layerId)}
          />

          <div className="min-w-0 space-y-6">
            {editorSession ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/30 bg-[#0e1525] px-4 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2 text-slate-200">
                    <Brush className="h-3.5 w-3.5 text-indigo-400" />
                    <span>
                      {editorSession.reconstructionMode
                        ? `Occluded Reconstruction on "${editorSession.layer.name}"`
                        : `Editing Layer "${editorSession.layer.name}"`}
                    </span>
                    <span className="text-slate-400">
                      · Saves updated pixels to working DERIVED_LAYER blob without altering source
                      artwork.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      guardUnsavedEditor('return to Layer Composition Canvas', () => {
                        setEditorSession(null);
                        setEditorDirty(false);
                        setEditorError(null);
                      })
                    }
                    className="text-xs font-medium text-indigo-300 hover:text-indigo-200 underline underline-offset-4 whitespace-nowrap"
                  >
                    Back to Layer Canvas
                  </button>
                </div>

                <PixelEditor
                  key={editorSession.sessionId}
                  initialWidth={editorSession.width}
                  initialHeight={editorSession.height}
                  initialPixels={editorSession.initialPixels}
                  sourceAlphaProfile={editorSession.layer.alphaProfile}
                  assetContext={{
                    mode: 'existing_version',
                    assetId: editorSession.layer.provenance.sourceAssetId ?? undefined,
                    slug: editorSession.layer.name,
                    versionId: editorSession.layer.provenance.sourceVersionId ?? undefined,
                    semver: 'layer',
                    logicalCategory: editorSession.layer.logicalCategory,
                  }}
                  isSaving={editorSaving}
                  saveError={editorError}
                  onDirtyChange={setEditorDirty}
                  onSave={handleSaveLayerPixelsFromEditor}
                  onCancel={() =>
                    guardUnsavedEditor('close Pixel Editor', () => {
                      setEditorSession(null);
                      setEditorDirty(false);
                      setEditorError(null);
                    })
                  }
                />
              </div>
            ) : activeProject ? (
              <>
                <LayerCompositionCanvas
                  project={activeProject}
                  selectedLayer={selectedLayer}
                  buffersBySha={buffersBySha}
                  categories={categories}
                  busy={busy}
                  selectionRect={selectionRect}
                  onSelectionChange={setSelectionRect}
                  onDirectionChange={(directionKey) =>
                    void patchActiveProject({ activeDirectionKey: directionKey })
                  }
                  onAddDeclaredDirection={(directionKey) =>
                    void patchActiveProject({
                      declaredDirections: Array.from(
                        new Set([...activeProject.declaredDirections, directionKey]),
                      ),
                      activeDirectionKey: directionKey,
                    })
                  }
                  onNudgeSelectedLayer={(dx, dy) => {
                    if (!selectedLayer) return;
                    const nowIso = new Date().toISOString();
                    void patchActiveProject({
                      layers: activeProject.layers.map((l) =>
                        l.layerId === selectedLayer.layerId
                          ? {
                              ...l,
                              position: { x: l.position.x + dx, y: l.position.y + dy },
                              updatedAt: nowIso,
                            }
                          : l,
                      ),
                    });
                  }}
                  onExtractSelection={handleExtractSelection}
                  onMaskOperation={handleMaskOperation}
                  onOpenSaveCompositeModal={() => {
                    setCompositeDisplayName(`${activeProject.title} Composite`);
                    setCompositeSlug(
                      `${activeProject.title.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40)}-composite`,
                    );
                    setShowCompositeModal(true);
                  }}
                />

                {selectedLayer && (
                  <LayerInspectorPanel
                    project={activeProject}
                    layer={selectedLayer}
                    categories={categories}
                    selectionRect={selectionRect}
                    busy={busy}
                    onUpdateLayer={(layerId, updater) => {
                      void patchActiveProject({
                        layers: activeProject.layers.map((l) =>
                          l.layerId === layerId ? updater(l) : l,
                        ),
                      });
                    }}
                    onEditInPixelEditor={(layerId, recon) =>
                      guardUnsavedEditor('edit layer in Pixel Editor', () => {
                        void handleEditLayerInPixelEditor(layerId, Boolean(recon));
                      })
                    }
                    onSaveLayerToLibrary={handleSaveLayerToLibrary}
                  />
                )}

                <LayerQAPanel
                  project={activeProject}
                  busy={busy}
                  onRunQA={() => void handleRunQA()}
                  onChangeEditorialStatus={(editorialStatus) =>
                    void patchActiveProject({ editorialStatus })
                  }
                  onUpdateQAConfig={(qaConfig) => void patchActiveProject({ qaConfig })}
                />
              </>
            ) : (
              <div className="rounded-xl border border-slate-800 bg-[#111723] p-10 text-center space-y-4">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-slate-700 bg-slate-900 text-indigo-400">
                  <Layers className="h-6 w-6" />
                </div>
                <div className="space-y-1.5 max-w-md mx-auto">
                  <h2 className="text-base font-semibold text-white">
                    Start Separating & Reconstructing Layers
                  </h2>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Seed a Layer Project from any artwork in your Library (characters, props,
                    buildings, icons, VFX) or create a blank multi-layer composition at custom
                    dimensions.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowNewProjectPanel(true)}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500"
                >
                  Create First Layer Project
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
