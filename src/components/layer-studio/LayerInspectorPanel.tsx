import { useState } from 'react';
import { Brush, Plus, Save, Trash2 } from 'lucide-react';
import type { ArtworkCategory } from '../../artwork-studio/index.ts';
import type { AlphaProfile, AssetKind } from '../../contracts/common.ts';
import {
  type IntentionalCutoutDeclaration,
  type IntentionalDetailDeclaration,
  type IntentionalDetailKind,
  type LayerBlendMode,
  type LayerProjectRecord,
  type LayerReconstructionStatus,
  type ReconstructedRegion,
  type StudioLayerRecord,
  TECHNICAL_LAYER_TYPE_OPTIONS,
  type TechnicalLayerType,
} from '../../layer-studio/index.ts';
import { type PixelRect, normalizeRect } from '../../pixel-editor/index.ts';

export interface LayerInspectorPanelProps {
  project: LayerProjectRecord;
  layer: StudioLayerRecord;
  categories: ArtworkCategory[];
  selectionRect: PixelRect | null;
  busy: boolean;
  onUpdateLayer: (layerId: string, updater: (prev: StudioLayerRecord) => StudioLayerRecord) => void;
  onEditInPixelEditor: (layerId: string, reconstructionMode?: boolean) => void;
  onSaveLayerToLibrary: (
    layerId: string,
    options: {
      slug?: string;
      displayName?: string;
      assetKind?: AssetKind;
      logicalCategory?: string;
      saveMode?: 'auto' | 'new_asset' | 'append_version';
    },
  ) => Promise<void>;
}

const ASSET_KINDS: AssetKind[] = [
  'character_part',
  'character_body',
  'equipment',
  'prop',
  'npc',
  'monster',
  'terrain_tile',
  'ui_icon',
  'vfx',
];

export function LayerInspectorPanel({
  project,
  layer,
  categories,
  selectionRect,
  busy,
  onUpdateLayer,
  onEditInPixelEditor,
  onSaveLayerToLibrary,
}: LayerInspectorPanelProps) {
  const [reconLabel, setReconLabel] = useState('Occluded surface repair');
  const [reconNote, setReconNote] = useState('');
  const [cutoutReason, setCutoutReason] = useState('');
  const [cutoutDirection, setCutoutDirection] = useState('ALL');
  const [cutoutApplyMask, setCutoutApplyMask] = useState(true);
  const [detailKind, setDetailKind] = useState<IntentionalDetailKind>('sparkles');
  const [detailReason, setDetailReason] = useState('');
  const [detailDirection, setDetailDirection] = useState('ALL');

  const [saveSlug, setSaveSlug] = useState('');
  const [saveDisplayName, setSaveDisplayName] = useState(layer.name);
  const [saveAssetKind, setSaveAssetKind] = useState<AssetKind>('character_part');

  const [newOverrideDir, setNewOverrideDir] = useState(
    project.declaredDirections.find((d) => d !== 'NONE') ?? 'S',
  );
  const [newOverrideZ, setNewOverrideZ] = useState(String(layer.zOrder));
  const [coordFeedback, setCoordFeedback] = useState<string | null>(null);

  const toLocalClampedRect = (canvasRect: PixelRect): PixelRect | null => {
    const lx0 = canvasRect.x - layer.position.x;
    const ly0 = canvasRect.y - layer.position.y;
    const lx1 = lx0 + canvasRect.width - 1;
    const ly1 = ly0 + canvasRect.height - 1;
    return normalizeRect(
      lx0,
      ly0,
      lx1,
      ly1,
      layer.pixelDimensions.width,
      layer.pixelDimensions.height,
    );
  };

  const handleAddReconstructedRegion = () => {
    setCoordFeedback(null);
    let rect: PixelRect;
    if (selectionRect) {
      const localRect = toLocalClampedRect(selectionRect);
      if (!localRect) {
        setCoordFeedback(
          'Active canvas selection does not overlap the selected layer bounds; adjust selection or deselect to use full layer.',
        );
        return;
      }
      rect = localRect;
    } else {
      rect = {
        x: 0,
        y: 0,
        width: layer.pixelDimensions.width,
        height: layer.pixelDimensions.height,
      };
    }

    const nextRegion: ReconstructedRegion = {
      regionId: `recon-${crypto.randomUUID().slice(0, 8)}`,
      label: reconLabel.trim() || 'Reconstructed occluded region',
      rect,
      directionKey: project.activeDirectionKey || 'NONE',
      note: reconNote.trim(),
    };
    onUpdateLayer(layer.layerId, (prev) => ({
      ...prev,
      reconstructionStatus:
        prev.reconstructionStatus === 'not_needed' ? 'reconstructed' : prev.reconstructionStatus,
      provenance: {
        ...prev.provenance,
        derivationOperation: 'occluded_reconstruction',
        reconstructedRegions: [...prev.provenance.reconstructedRegions, nextRegion],
      },
      updatedAt: new Date().toISOString(),
    }));
    setReconNote('');
  };

  const handleAddIntentionalCutout = () => {
    setCoordFeedback(null);
    const reason = cutoutReason.trim();
    if (!reason) return;
    let localRect: PixelRect | undefined;
    if (selectionRect) {
      const clamped = toLocalClampedRect(selectionRect);
      if (!clamped) {
        setCoordFeedback(
          'Active canvas selection does not overlap the selected layer bounds; clear selection to declare a layer-wide cutout.',
        );
        return;
      }
      localRect = clamped;
    }

    const cutout: IntentionalCutoutDeclaration = {
      cutoutId: `cutout-${crypto.randomUUID().slice(0, 8)}`,
      directionKey: cutoutDirection || 'ALL',
      rect: localRect,
      reason,
    };

    onUpdateLayer(layer.layerId, (prev) => ({
      ...prev,
      reconstructionStatus: 'intentional_cutout',
      maskInfo:
        cutoutApplyMask && localRect
          ? {
              enabled: true,
              mode: 'cutout_rect',
              cutoutRects: [...prev.maskInfo.cutoutRects, localRect],
            }
          : prev.maskInfo,
      provenance: {
        ...prev.provenance,
        intentionalCutouts: [...prev.provenance.intentionalCutouts, cutout],
      },
      updatedAt: new Date().toISOString(),
    }));
    setCutoutReason('');
  };

  const handleAddIntentionalDetail = () => {
    setCoordFeedback(null);
    const reason = detailReason.trim();
    if (!reason) return;
    let localRect: PixelRect | undefined;
    if (selectionRect) {
      const clamped = toLocalClampedRect(selectionRect);
      if (!clamped) {
        setCoordFeedback(
          'Active canvas selection does not overlap the selected layer bounds; clear selection to declare a layer-wide intentional detail.',
        );
        return;
      }
      localRect = clamped;
    }

    const detail: IntentionalDetailDeclaration = {
      detailId: `detail-${crypto.randomUUID().slice(0, 8)}`,
      kind: detailKind,
      directionKey: detailDirection || 'ALL',
      rect: localRect,
      reason,
    };

    onUpdateLayer(layer.layerId, (prev) => ({
      ...prev,
      provenance: {
        ...prev.provenance,
        intentionalDetails: [...(prev.provenance.intentionalDetails ?? []), detail],
      },
      updatedAt: new Date().toISOString(),
    }));
    setDetailReason('');
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-5 text-xs">
      {/* Header + Edit / Reconstruct CTA */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Layer Inspector: {layer.name}</h3>
          <p className="text-[11px] font-mono text-slate-400 mt-0.5">
            ID: {layer.layerId} · {layer.pixelDimensions.width}×{layer.pixelDimensions.height} px ·
            Operation: {layer.provenance.derivationOperation}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => onEditInPixelEditor(layer.layerId, false)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-medium text-slate-100 hover:bg-slate-800"
          >
            <Brush className="h-3.5 w-3.5" />
            <span>Edit in Pixel Editor</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onEditInPixelEditor(layer.layerId, true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500"
          >
            <Brush className="h-3.5 w-3.5" />
            <span>Reconstruct Occluded Pixels</span>
          </button>
        </div>
      </div>

      {/* Core Properties Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <label className="space-y-1">
          <span className="text-slate-400">Layer Name</span>
          <input
            type="text"
            value={layer.name}
            onChange={(e) =>
              onUpdateLayer(layer.layerId, (prev) => ({
                ...prev,
                name: e.target.value,
                updatedAt: new Date().toISOString(),
              }))
            }
            className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
          />
        </label>

        <label className="space-y-1">
          <span className="text-slate-400">Logical Category (Universal + Custom)</span>
          <select
            value={layer.logicalCategory}
            onChange={(e) =>
              onUpdateLayer(layer.layerId, (prev) => ({
                ...prev,
                logicalCategory: e.target.value,
                updatedAt: new Date().toISOString(),
              }))
            }
            className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
          >
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.label}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1">
          <span className="text-slate-400">Technical Layer Type</span>
          <select
            value={layer.technicalLayerType}
            onChange={(e) =>
              onUpdateLayer(layer.layerId, (prev) => ({
                ...prev,
                technicalLayerType: e.target.value as TechnicalLayerType,
                updatedAt: new Date().toISOString(),
              }))
            }
            className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
          >
            {TECHNICAL_LAYER_TYPE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1">
          <span className="text-slate-400">Blend Mode & Alpha Profile</span>
          <div className="grid grid-cols-2 gap-2">
            <select
              value={layer.blendMode}
              onChange={(e) =>
                onUpdateLayer(layer.layerId, (prev) => ({
                  ...prev,
                  blendMode: e.target.value as LayerBlendMode,
                  updatedAt: new Date().toISOString(),
                }))
              }
              className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
            >
              <option value="normal">normal</option>
              <option value="multiply">multiply</option>
              <option value="screen">screen</option>
              <option value="overlay">overlay</option>
            </select>
            <select
              value={layer.alphaProfile}
              onChange={(e) =>
                onUpdateLayer(layer.layerId, (prev) => ({
                  ...prev,
                  alphaProfile: e.target.value as AlphaProfile,
                  updatedAt: new Date().toISOString(),
                }))
              }
              className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
            >
              <option value="binary_pixel_art">binary_pixel_art</option>
              <option value="antialiased_rgba">antialiased_rgba</option>
            </select>
          </div>
        </label>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-slate-400">
            <span>Opacity</span>
            <span className="font-mono tabular-nums text-white">
              {Math.round(layer.opacity * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(layer.opacity * 100)}
            onChange={(e) =>
              onUpdateLayer(layer.layerId, (prev) => ({
                ...prev,
                opacity: Number(e.target.value) / 100,
                updatedAt: new Date().toISOString(),
              }))
            }
            className="w-full accent-indigo-500"
          />
        </div>

        <div className="grid grid-cols-3 gap-2">
          <label className="space-y-1">
            <span className="text-slate-400">Canvas X</span>
            <input
              type="number"
              value={layer.position.x}
              onChange={(e) =>
                onUpdateLayer(layer.layerId, (prev) => ({
                  ...prev,
                  position: { ...prev.position, x: Number.parseInt(e.target.value, 10) || 0 },
                  updatedAt: new Date().toISOString(),
                }))
              }
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-400">Canvas Y</span>
            <input
              type="number"
              value={layer.position.y}
              onChange={(e) =>
                onUpdateLayer(layer.layerId, (prev) => ({
                  ...prev,
                  position: { ...prev.position, y: Number.parseInt(e.target.value, 10) || 0 },
                  updatedAt: new Date().toISOString(),
                }))
              }
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-400">Base Z</span>
            <input
              type="number"
              value={layer.zOrder}
              onChange={(e) =>
                onUpdateLayer(layer.layerId, (prev) => ({
                  ...prev,
                  zOrder: Number.parseInt(e.target.value, 10) || 0,
                  updatedAt: new Date().toISOString(),
                }))
              }
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
            />
          </label>
        </div>
      </div>

      {/* Direction-Specific Z Overrides */}
      <div className="border-t border-slate-800 pt-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-slate-200">Directional Z-Order Overrides</span>
          <span className="text-[11px] text-slate-400">
            Override stacking order for specific facing directions (e.g. cloak behind in S, in front in N).
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={newOverrideDir}
            onChange={(e) => setNewOverrideDir(e.target.value.toUpperCase())}
            placeholder="Dir (S, N, SW)"
            className="w-24 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
          />
          <input
            type="number"
            value={newOverrideZ}
            onChange={(e) => setNewOverrideZ(e.target.value)}
            placeholder="Z-order"
            className="w-24 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
          />
          <button
            type="button"
            onClick={() => {
              const dir = newOverrideDir.trim();
              const zVal = Number.parseInt(newOverrideZ, 10);
              if (!dir || !Number.isFinite(zVal)) return;
              onUpdateLayer(layer.layerId, (prev) => ({
                ...prev,
                directionalZOverrides: {
                  ...prev.directionalZOverrides,
                  [dir]: zVal,
                },
                updatedAt: new Date().toISOString(),
              }));
            }}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 hover:bg-slate-800"
          >
            <Plus className="h-3 w-3" />
            <span>Set Override</span>
          </button>
        </div>

        {Object.keys(layer.directionalZOverrides).length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {Object.entries(layer.directionalZOverrides).map(([dir, zVal]) => (
              <div
                key={dir}
                className="inline-flex items-center gap-2 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px]"
              >
                <span className="text-indigo-300">{dir}</span>
                <span className="text-white">z:{zVal}</span>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateLayer(layer.layerId, (prev) => {
                      const next = { ...prev.directionalZOverrides };
                      delete next[dir];
                      return { ...prev, directionalZOverrides: next, updatedAt: new Date().toISOString() };
                    })
                  }
                  className="text-slate-400 hover:text-rose-300"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Occluded Reconstruction & Intentional Cutouts */}
      <div className="border-t border-slate-800 pt-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-slate-200">
            Occluded Reconstruction & Intentional Cutouts
          </span>
          <select
            aria-label="Reconstruction status"
            value={layer.reconstructionStatus}
            onChange={(e) =>
              onUpdateLayer(layer.layerId, (prev) => ({
                ...prev,
                reconstructionStatus: e.target.value as LayerReconstructionStatus,
                updatedAt: new Date().toISOString(),
              }))
            }
            className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-100"
          >
            <option value="not_needed">Not needed</option>
            <option value="pending">Pending reconstruction</option>
            <option value="in_progress">In progress</option>
            <option value="reconstructed">Reconstructed</option>
            <option value="intentional_cutout">Intentional cutout</option>
          </select>
        </div>

        {/* Reconstructed Regions */}
        {coordFeedback && (
          <p role="alert" className="text-[11px] text-amber-300">
            {coordFeedback}
          </p>
        )}
        <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-slate-200">
              Reconstructed Regions ({layer.provenance.reconstructedRegions.length})
            </span>
            <button
              type="button"
              onClick={handleAddReconstructedRegion}
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
            >
              <Plus className="h-3 w-3" />
              <span>Record Reconstructed Region ({selectionRect ? 'from selection' : 'full layer'})</span>
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="text"
              value={reconLabel}
              onChange={(e) => setReconLabel(e.target.value)}
              placeholder="Region label (e.g. Chest behind scarf)"
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
            />
            <input
              type="text"
              value={reconNote}
              onChange={(e) => setReconNote(e.target.value)}
              placeholder="Optional reconstruction note"
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
            />
          </div>
          {layer.provenance.reconstructedRegions.map((reg) => (
            <div
              key={reg.regionId}
              className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-[11px]"
            >
              <span className="text-slate-200">
                <strong>{reg.label}</strong> ·{' '}
                <span className="font-mono">
                  {reg.rect.x},{reg.rect.y} ({reg.rect.width}×{reg.rect.height})
                </span>{' '}
                · {reg.directionKey}
              </span>
              <button
                type="button"
                onClick={() =>
                  onUpdateLayer(layer.layerId, (prev) => ({
                    ...prev,
                    provenance: {
                      ...prev.provenance,
                      reconstructedRegions: prev.provenance.reconstructedRegions.filter(
                        (r) => r.regionId !== reg.regionId,
                      ),
                    },
                    updatedAt: new Date().toISOString(),
                  }))
                }
                className="text-slate-400 hover:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>

        {/* Intentional Cutouts */}
        <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2">
          <span className="block font-medium text-slate-200">
            Intentional Cutout Declarations ({layer.provenance.intentionalCutouts.length})
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_110px_auto] gap-2 items-center">
            <input
              type="text"
              value={cutoutReason}
              onChange={(e) => setCutoutReason(e.target.value)}
              placeholder="Reason cutout stays transparent (e.g. Window opening, Sleeve gap)"
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
            />
            <select
              value={cutoutDirection}
              onChange={(e) => setCutoutDirection(e.target.value)}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
            >
              <option value="ALL">ALL dirs</option>
              {project.declaredDirections.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!cutoutReason.trim()}
              onClick={handleAddIntentionalCutout}
              className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 hover:bg-slate-800 disabled:opacity-45 whitespace-nowrap"
            >
              Declare Cutout
            </button>
          </div>
          <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <input
              type="checkbox"
              checked={cutoutApplyMask}
              onChange={(e) => setCutoutApplyMask(e.target.checked)}
            />
            <span>Apply active canvas selection rectangle as live cutout mask</span>
          </label>
          {layer.provenance.intentionalCutouts.map((cut) => (
            <div
              key={cut.cutoutId}
              className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-[11px]"
            >
              <span className="text-slate-200">
                <strong>{cut.directionKey}</strong> · {cut.reason}
                {cut.rect
                  ? ` · ${cut.rect.x},${cut.rect.y} (${cut.rect.width}×${cut.rect.height})`
                  : ''}
              </span>
              <button
                type="button"
                onClick={() =>
                  onUpdateLayer(layer.layerId, (prev) => {
                    let removedOneMask = false;
                    const nextCutoutRects =
                      cut.rect && prev.maskInfo.enabled && prev.maskInfo.mode === 'cutout_rect'
                        ? prev.maskInfo.cutoutRects.filter((r) => {
                            if (
                              !removedOneMask &&
                              r.x === cut.rect!.x &&
                              r.y === cut.rect!.y &&
                              r.width === cut.rect!.width &&
                              r.height === cut.rect!.height
                            ) {
                              removedOneMask = true;
                              return false;
                            }
                            return true;
                          })
                        : prev.maskInfo.cutoutRects;

                    return {
                      ...prev,
                      maskInfo:
                        nextCutoutRects.length === 0 && prev.maskInfo.mode === 'cutout_rect'
                          ? { ...prev.maskInfo, enabled: false, mode: 'none', cutoutRects: [] }
                          : { ...prev.maskInfo, cutoutRects: nextCutoutRects },
                      provenance: {
                        ...prev.provenance,
                        intentionalCutouts: prev.provenance.intentionalCutouts.filter(
                          (c) => c.cutoutId !== cut.cutoutId,
                        ),
                      },
                      updatedAt: new Date().toISOString(),
                    };
                  })
                }
                className="text-slate-400 hover:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>

        {/* Intentional Detail Declarations (Sparkles / Dithering / Foliage / Sparse Motifs) */}
        <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2">
          <span className="block font-medium text-slate-200">
            Intentional Detail Declarations ({(layer.provenance.intentionalDetails ?? []).length})
          </span>
          <p className="text-[11px] text-slate-400">
            Declare intentional isolated pixels (sparkles, dithering, leaf tips, glints, sparse motifs)
            for the active selection or entire layer so QA verifies them explicitly instead of guessing intent.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-[120px_1fr_100px_auto] gap-2 items-center">
            <select
              aria-label="Intentional detail kind"
              value={detailKind}
              onChange={(e) => setDetailKind(e.target.value as IntentionalDetailKind)}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
            >
              <option value="sparkles">sparkles</option>
              <option value="dithering">dithering</option>
              <option value="foliage">foliage</option>
              <option value="particles">particles</option>
              <option value="glints">glints</option>
              <option value="stipple">stipple</option>
              <option value="sparse_motif">sparse_motif</option>
              <option value="custom">custom</option>
            </select>
            <input
              type="text"
              value={detailReason}
              onChange={(e) => setDetailReason(e.target.value)}
              placeholder="Reason isolated pixels are intentional (e.g. Arcane wand sparkles)"
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
            />
            <select
              aria-label="Intentional detail direction"
              value={detailDirection}
              onChange={(e) => setDetailDirection(e.target.value)}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
            >
              <option value="ALL">ALL dirs</option>
              {project.declaredDirections.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!detailReason.trim()}
              onClick={handleAddIntentionalDetail}
              className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 hover:bg-slate-800 disabled:opacity-45 whitespace-nowrap"
            >
              Declare Detail
            </button>
          </div>
          {(layer.provenance.intentionalDetails ?? []).map((det) => (
            <div
              key={det.detailId}
              className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-[11px]"
            >
              <span className="text-slate-200">
                <strong>{det.kind}</strong> · {det.directionKey} · {det.reason}
                {det.rect
                  ? ` · ${det.rect.x},${det.rect.y} (${det.rect.width}×${det.rect.height})`
                  : ' · layer-wide'}
              </span>
              <button
                type="button"
                onClick={() =>
                  onUpdateLayer(layer.layerId, (prev) => ({
                    ...prev,
                    provenance: {
                      ...prev.provenance,
                      intentionalDetails: (prev.provenance.intentionalDetails ?? []).filter(
                        (d) => d.detailId !== det.detailId,
                      ),
                    },
                    updatedAt: new Date().toISOString(),
                  }))
                }
                className="text-slate-400 hover:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Provenance & Save Layer to Library */}
      <div className="border-t border-slate-800 pt-3 space-y-3">
        <div className="space-y-1">
          <span className="font-semibold text-slate-200">Provenance & Library Persistence</span>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] pt-1">
            <dt className="text-slate-400">Source Asset / Version</dt>
            <dd className="text-right font-mono text-slate-200 truncate">
              {layer.provenance.sourceAssetId
                ? `${layer.provenance.sourceAssetId} (${layer.provenance.sourceVersionId ?? '-'})`
                : 'Manual standalone layer'}
            </dd>
            <dt className="text-slate-400">Root Original Version</dt>
            <dd className="text-right font-mono text-slate-200 truncate">
              {layer.provenance.rootOriginalVersionId ?? 'None'}
            </dd>
            <dt className="text-slate-400">Extracted Source Region</dt>
            <dd className="text-right font-mono text-slate-200">
              {layer.provenance.sourceRegion
                ? `${layer.provenance.sourceRegion.x},${layer.provenance.sourceRegion.y} (${layer.provenance.sourceRegion.width}×${layer.provenance.sourceRegion.height})`
                : 'Full layer'}
            </dd>
            <dt className="text-slate-400">Working Blob SHA-256</dt>
            <dd className="text-right font-mono text-slate-300 truncate">
              {layer.workingBlobSha256 ?? 'None'}
            </dd>
            <dt className="text-slate-400">Saved Library Asset</dt>
            <dd className="text-right font-mono text-indigo-300 truncate">
              {layer.provenance.persistedAssetId
                ? `${layer.provenance.persistedAssetId} · ${layer.provenance.persistedBlobRole ?? 'DERIVED_LAYER'}`
                : 'Not yet persisted as standalone asset'}
            </dd>
          </dl>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={saveDisplayName}
              onChange={(e) => setSaveDisplayName(e.target.value)}
              placeholder="Display name"
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
            />
            <input
              type="text"
              value={saveSlug}
              onChange={(e) => setSaveSlug(e.target.value)}
              placeholder="Optional slug (auto if blank)"
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white font-mono"
            />
            <select
              value={saveAssetKind}
              onChange={(e) => setSaveAssetKind(e.target.value as AssetKind)}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
            >
              {ASSET_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {layer.provenance.persistedAssetId &&
              layer.provenance.persistedAssetId !== project.sourceAssetId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void onSaveLayerToLibrary(layer.layerId, {
                      displayName: saveDisplayName.trim() || layer.name,
                      assetKind: saveAssetKind,
                      logicalCategory: layer.logicalCategory,
                      saveMode: 'append_version',
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-950/40 px-3 py-1.5 font-medium text-indigo-200 hover:bg-indigo-900/50 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>Save New Layer Version</span>
                </button>
              )}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void onSaveLayerToLibrary(layer.layerId, {
                  slug: saveSlug.trim() || undefined,
                  displayName: saveDisplayName.trim() || layer.name,
                  assetKind: saveAssetKind,
                  logicalCategory: layer.logicalCategory,
                  saveMode: 'new_asset',
                })
              }
              className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              <span>Save Layer as Library Asset (DERIVED_LAYER)</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
