import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Brush,
  Copy,
  Eye,
  EyeOff,
  FolderPlus,
  Layers,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import {
  type ArtworkCategory,
  formatCategoryDisplayLabel,
} from '../../artwork-studio/index.ts';
import type { AlphaProfile } from '../../contracts/common.ts';
import {
  type LayerProjectRecord,
  type LayerReconstructionStatus,
  type StudioLayerRecord,
  TECHNICAL_LAYER_TYPE_OPTIONS,
  type TechnicalLayerType,
  resolveEffectiveZOrder,
  sortLayersForDirection,
} from '../../layer-studio/index.ts';
import { CHECKERBOARD_STYLE } from '../artwork-studio/types.ts';

export interface LayerListPanelProps {
  projects: LayerProjectRecord[];
  activeProject: LayerProjectRecord | null;
  selectedLayerId: string | null;
  categories: ArtworkCategory[];
  busy: boolean;
  onSelectProject: (projectId: string) => void;
  onOpenNewProjectModal: () => void;
  onSelectLayer: (layerId: string) => void;
  onCreateLayer: (input: {
    name: string;
    logicalCategory: string;
    technicalLayerType: TechnicalLayerType;
    width?: number;
    height?: number;
    alphaProfile: AlphaProfile;
    reconstructionStatus: LayerReconstructionStatus;
  }) => Promise<boolean>;
  onToggleVisibility: (layerId: string) => void;
  onMoveLayerZ: (layerId: string, direction: 'up' | 'down') => void;
  onDuplicateLayer: (layerId: string) => void;
  onEditLayerInPixelEditor: (layerId: string) => void;
  onSaveLayerToLibrary: (layerId: string) => void;
  onDeleteWorkingLayer: (layerId: string) => void;
}

export function LayerListPanel({
  projects,
  activeProject,
  selectedLayerId,
  categories,
  busy,
  onSelectProject,
  onOpenNewProjectModal,
  onSelectLayer,
  onCreateLayer,
  onToggleVisibility,
  onMoveLayerZ,
  onDuplicateLayer,
  onEditLayerInPixelEditor,
  onSaveLayerToLibrary,
  onDeleteWorkingLayer,
}: LayerListPanelProps) {
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState('effects_and_misc');
  const [newTechType, setNewTechType] = useState<TechnicalLayerType>('manual_paint');
  const [customDims, setCustomDims] = useState(false);
  const [newWidth, setNewWidth] = useState('64');
  const [newHeight, setNewHeight] = useState('64');
  const [newAlphaProfile, setNewAlphaProfile] = useState<AlphaProfile>('binary_pixel_art');
  const [newReconStatus, setNewReconStatus] = useState<LayerReconstructionStatus>('not_needed');

  const activeDir = activeProject?.activeDirectionKey || 'NONE';

  // Display top-most layer first (highest effective Z at top, like standard illustration editors)
  const orderedTopToBottom: StudioLayerRecord[] = activeProject
    ? [...sortLayersForDirection(activeProject.layers, activeDir)].reverse()
    : [];

  const handleSubmitNewLayer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject) return;
    const trimmed = newName.trim();
    if (!trimmed) return;
    const width = customDims ? Number.parseInt(newWidth, 10) : activeProject.canvasDimensions.width;
    const height = customDims
      ? Number.parseInt(newHeight, 10)
      : activeProject.canvasDimensions.height;

    const ok = await onCreateLayer({
      name: trimmed,
      logicalCategory: newCategory,
      technicalLayerType: newTechType,
      width: Number.isFinite(width) && width > 0 ? width : activeProject.canvasDimensions.width,
      height: Number.isFinite(height) && height > 0 ? height : activeProject.canvasDimensions.height,
      alphaProfile: newAlphaProfile,
      reconstructionStatus: newReconStatus,
    });
    if (ok) {
      setNewName('');
      setCustomDims(false);
      setShowCreateForm(false);
    }
  };

  return (
    <aside className="rounded-xl border border-slate-800 bg-[#111723] overflow-hidden flex flex-col">
      {/* Project Switcher Header */}
      <div className="border-b border-slate-800 bg-[#0d121c] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-indigo-400 shrink-0" />
            <h2 className="text-sm font-semibold text-white">Layer Projects</h2>
          </div>
          <button
            type="button"
            onClick={onOpenNewProjectModal}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-100 hover:bg-slate-800 whitespace-nowrap"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            <span>New Project</span>
          </button>
        </div>

        {projects.length > 0 ? (
          <select
            aria-label="Active layer project"
            value={activeProject?.projectId ?? ''}
            onChange={(e) => onSelectProject(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
          >
            {projects.map((p) => (
              <option key={p.projectId} value={p.projectId}>
                {p.title} ({p.layers.length} layers · {p.canvasDimensions.width}×
                {p.canvasDimensions.height})
              </option>
            ))}
          </select>
        ) : (
          <p className="text-xs text-slate-400">
            No layer projects yet. Seed one from an Artwork Studio asset or start a blank canvas.
          </p>
        )}
      </div>

      {activeProject && (
        <>
          {/* Layer Stack Toolbar */}
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5 bg-[#0f1522]">
            <span className="text-xs font-medium text-slate-300">
              Layers ({activeProject.layers.length}) · Order: {activeDir}
            </span>
            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Layer</span>
            </button>
          </div>

          {/* Inline Manual Layer Creation Form */}
          {showCreateForm && (
            <form
              onSubmit={(e) => void handleSubmitNewLayer(e)}
              className="border-b border-slate-800 bg-[#0c111b] p-3.5 space-y-2.5 text-xs"
            >
              <p className="font-semibold text-white">Create Blank Working Layer</p>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Layer name (e.g. Cape Underlay, Lantern Glow)"
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
              />
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">Category</span>
                  <select
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
                  >
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">Layer Type</span>
                  <select
                    value={newTechType}
                    onChange={(e) => {
                      const next = e.target.value as TechnicalLayerType;
                      setNewTechType(next);
                      if (next === 'reconstructed_surface') {
                        setNewReconStatus('pending');
                      }
                    }}
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
                  >
                    {TECHNICAL_LAYER_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">Alpha Profile</span>
                  <select
                    value={newAlphaProfile}
                    onChange={(e) => setNewAlphaProfile(e.target.value as AlphaProfile)}
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
                  >
                    <option value="binary_pixel_art">binary_pixel_art</option>
                    <option value="antialiased_rgba">antialiased_rgba</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">Reconstruction</span>
                  <select
                    value={newReconStatus}
                    onChange={(e) => setNewReconStatus(e.target.value as LayerReconstructionStatus)}
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
                  >
                    <option value="not_needed">Not needed</option>
                    <option value="pending">Pending reconstruction</option>
                    <option value="in_progress">In progress</option>
                    <option value="reconstructed">Reconstructed</option>
                    <option value="intentional_cutout">Intentional cutout</option>
                  </select>
                </label>
              </div>

              <label className="flex items-center gap-2 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={customDims}
                  onChange={(e) => setCustomDims(e.target.checked)}
                />
                <span>Use custom pixel dimensions (mixed source sizes allowed)</span>
              </label>

              {customDims && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min={1}
                    max={2048}
                    value={newWidth}
                    onChange={(e) => setNewWidth(e.target.value)}
                    placeholder="Width px"
                    className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-white font-mono"
                  />
                  <input
                    type="number"
                    min={1}
                    max={2048}
                    value={newHeight}
                    onChange={(e) => setNewHeight(e.target.value)}
                    placeholder="Height px"
                    className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-white font-mono"
                  />
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-300 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || !newName.trim()}
                  className="rounded-md bg-indigo-600 px-3 py-1 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  Create Layer
                </button>
              </div>
            </form>
          )}

          {/* Layer Stack List */}
          <div className="divide-y divide-slate-800/80 max-h-[600px] overflow-y-auto">
            {orderedTopToBottom.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                No layers in this project. Add a manual layer above.
              </div>
            ) : (
              orderedTopToBottom.map((layer, idx) => {
                const isSelected = layer.layerId === selectedLayerId;
                const effectiveZ = resolveEffectiveZOrder(layer, activeDir);
                const categoryLabel = formatCategoryDisplayLabel(layer.logicalCategory, categories);

                return (
                  <div
                    key={layer.layerId}
                    className={`p-3 transition-colors ${
                      isSelected ? 'bg-indigo-950/35' : 'hover:bg-slate-900/60'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <button
                        type="button"
                        aria-label={layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`}
                        onClick={() => onToggleVisibility(layer.layerId)}
                        className={`mt-1 rounded p-1 border transition-colors ${
                          layer.visible
                            ? 'border-slate-700 bg-slate-900 text-slate-200 hover:text-white'
                            : 'border-slate-800 bg-slate-950 text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        {layer.visible ? (
                          <Eye className="h-3.5 w-3.5" />
                        ) : (
                          <EyeOff className="h-3.5 w-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => onSelectLayer(layer.layerId)}
                        className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                      >
                        <div
                          className="h-10 w-10 shrink-0 rounded border border-slate-700 overflow-hidden flex items-center justify-center"
                          style={CHECKERBOARD_STYLE}
                        >
                          {layer.workingBlobSha256 && (
                            <img
                              src={`/api/library/blobs/${encodeURIComponent(layer.workingBlobSha256)}`}
                              alt={layer.name}
                              referrerPolicy="no-referrer"
                              style={{ imageRendering: 'pixelated' }}
                              className="max-h-full max-w-full object-contain"
                            />
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p className="truncate text-xs font-semibold text-white">{layer.name}</p>
                            <span className="font-mono text-[11px] tabular-nums text-slate-400 shrink-0">
                              z:{effectiveZ}
                            </span>
                          </div>
                          <p className="truncate text-[11px] text-slate-400 mt-0.5">
                            {categoryLabel} · {layer.technicalLayerType}
                          </p>
                          <p className="truncate text-[11px] font-mono tabular-nums text-slate-400 mt-0.5">
                            {layer.pixelDimensions.width}×{layer.pixelDimensions.height} · @({layer.position.x},{layer.position.y}) · {Math.round(layer.opacity * 100)}%
                          </p>
                          {(layer.reconstructionStatus !== 'not_needed' ||
                            layer.provenance.persistedAssetId) && (
                            <p className="truncate text-[11px] text-indigo-300 mt-0.5">
                              {layer.reconstructionStatus !== 'not_needed'
                                ? `Recon: ${layer.reconstructionStatus}`
                                : ''}
                              {layer.reconstructionStatus !== 'not_needed' &&
                              layer.provenance.persistedAssetId
                                ? ' · '
                                : ''}
                              {layer.provenance.persistedAssetId
                                ? `Saved (${layer.provenance.persistedBlobRole ?? 'DERIVED_LAYER'})`
                                : ''}
                            </p>
                          )}
                        </div>
                      </button>
                    </div>

                    {/* Layer Action Strip */}
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1 pl-7">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={busy || idx === 0}
                          onClick={() => onMoveLayerZ(layer.layerId, 'up')}
                          title="Bring forward (higher Z)"
                          className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:text-white disabled:opacity-40"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={busy || idx === orderedTopToBottom.length - 1}
                          onClick={() => onMoveLayerZ(layer.layerId, 'down')}
                          title="Send backward (lower Z)"
                          className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:text-white disabled:opacity-40"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onDuplicateLayer(layer.layerId)}
                          title="Duplicate working layer"
                          className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:text-white disabled:opacity-40"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onEditLayerInPixelEditor(layer.layerId)}
                          title="Edit layer in Pixel Editor"
                          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
                        >
                          <Brush className="h-3 w-3" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onSaveLayerToLibrary(layer.layerId)}
                          title="Save individual layer to Library"
                          className="inline-flex items-center gap-1 rounded border border-indigo-500/40 bg-indigo-950/40 px-2 py-0.5 text-[11px] font-medium text-indigo-200 hover:bg-indigo-900/50"
                        >
                          <Save className="h-3 w-3" />
                          <span>Save</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onDeleteWorkingLayer(layer.layerId)}
                          title="Remove from working project only (never deletes Library assets)"
                          className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-400 hover:text-rose-300"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="border-t border-slate-800 bg-[#0d121c] px-3.5 py-2 text-[11px] text-slate-400">
            Removing a working layer clears it from this composition only; saved Library assets and
            protected blobs remain immutable.
          </div>
        </>
      )}
    </aside>
  );
}
