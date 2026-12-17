import { useEffect, useState } from 'react';
import { Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import type { ArtworkCategory } from '../../artwork-studio/index.ts';
import type { AssetKind } from '../../contracts/common.ts';
import type { ArtworkDetailsPayload } from './types.ts';

export interface ArtworkMetadataPanelProps {
  details: ArtworkDetailsPayload;
  categories: ArtworkCategory[];
  saving: boolean;
  error: string | null;
  successMessage: string | null;
  onSaveMetadata: (updates: {
    displayName: string;
    slug: string;
    assetKind: AssetKind;
    logicalCategory: string;
    tags: string[];
    description: string;
    sourceAttribution: string;
    customMetadata: Record<string, string>;
  }) => Promise<boolean>;
}

interface CustomFieldEntry {
  id: string;
  key: string;
  value: string;
}

export function ArtworkMetadataPanel({
  details,
  categories,
  saving,
  error,
  successMessage,
  onSaveMetadata,
}: ArtworkMetadataPanelProps) {
  const initialDisplayName = details.descriptiveMetadata?.displayName ?? details.asset.slug;
  const initialDescription = details.descriptiveMetadata?.description ?? '';
  const initialAttribution = details.descriptiveMetadata?.sourceAttribution ?? '';
  const initialCustom = details.descriptiveMetadata?.customMetadata ?? {};

  const [displayName, setDisplayName] = useState(initialDisplayName);
  const [slug, setSlug] = useState(details.asset.slug);
  const [assetKind, setAssetKind] = useState<AssetKind>(details.asset.assetKind);
  const [logicalCategory, setLogicalCategory] = useState(details.asset.logicalCategory);
  const [tagsText, setTagsText] = useState(details.asset.tags.join(', '));
  const [description, setDescription] = useState(initialDescription);
  const [sourceAttribution, setSourceAttribution] = useState(initialAttribution);
  const [customFields, setCustomFields] = useState<CustomFieldEntry[]>(() =>
    Object.entries(initialCustom).map(([key, value], idx) => ({
      id: `${idx}-${key}`,
      key,
      value,
    })),
  );

  useEffect(() => {
    setDisplayName(details.descriptiveMetadata?.displayName ?? details.asset.slug);
    setSlug(details.asset.slug);
    setAssetKind(details.asset.assetKind);
    setLogicalCategory(details.asset.logicalCategory);
    setTagsText(details.asset.tags.join(', '));
    setDescription(details.descriptiveMetadata?.description ?? '');
    setSourceAttribution(details.descriptiveMetadata?.sourceAttribution ?? '');
    setCustomFields(
      Object.entries(details.descriptiveMetadata?.customMetadata ?? {}).map(([key, value], idx) => ({
        id: `${idx}-${key}`,
        key,
        value,
      })),
    );
  }, [details]);

  const handleReset = () => {
    setDisplayName(initialDisplayName);
    setSlug(details.asset.slug);
    setAssetKind(details.asset.assetKind);
    setLogicalCategory(details.asset.logicalCategory);
    setTagsText(details.asset.tags.join(', '));
    setDescription(initialDescription);
    setSourceAttribution(initialAttribution);
    setCustomFields(
      Object.entries(initialCustom).map(([key, value], idx) => ({
        id: `${idx}-${key}`,
        key,
        value,
      })),
    );
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const parsedTags = Array.from(
      new Set(
        tagsText
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    );
    const customMetadata: Record<string, string> = {};
    for (const row of customFields) {
      const k = row.key.trim();
      if (k.length > 0) {
        customMetadata[k] = row.value.trim();
      }
    }

    await onSaveMetadata({
      displayName: displayName.trim() || slug.trim(),
      slug: slug.trim(),
      assetKind,
      logicalCategory,
      tags: parsedTags,
      description: description.trim(),
      sourceAttribution: sourceAttribution.trim(),
      customMetadata,
    });
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-[#111723] p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Artwork Metadata</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Descriptive updates follow Library rules and never alter immutable historical versions.
          </p>
        </div>
        <span className="font-mono text-[11px] text-slate-500">
          {details.asset.assetId}
        </span>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-200"
        >
          {error}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-200"
        >
          {successMessage}
        </div>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 text-xs">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          <div className="space-y-1">
            <label htmlFor="meta-display-name" className="block font-medium text-slate-300">
              Asset Name
            </label>
            <input
              id="meta-display-name"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="meta-slug" className="block font-medium text-slate-300">
              Unique Library Slug
            </label>
            <input
              id="meta-slug"
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="meta-category" className="block font-medium text-slate-300">
              Logical Category
            </label>
            <select
              id="meta-category"
              value={logicalCategory}
              onChange={(e) => setLogicalCategory(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
            >
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="meta-kind" className="block font-medium text-slate-300">
              Asset Kind
            </label>
            <select
              id="meta-kind"
              value={assetKind}
              onChange={(e) => setAssetKind(e.target.value as AssetKind)}
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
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
        </div>

        <div className="space-y-1">
          <label htmlFor="meta-tags" className="block font-medium text-slate-300">
            Tags (comma-separated)
          </label>
          <input
            id="meta-tags"
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="pixel-art, medieval, iron, overworld"
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="meta-description" className="block font-medium text-slate-300">
            Description
          </label>
          <textarea
            id="meta-description"
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Notes about intended usage, visual silhouette, or art notes..."
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="meta-attribution" className="block font-medium text-slate-300">
            Source Attribution / Provenance Note
          </label>
          <input
            id="meta-attribution"
            type="text"
            value={sourceAttribution}
            onChange={(e) => setSourceAttribution(e.target.value)}
            placeholder="Original studio sketch, license, or source artist reference"
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
          />
        </div>

        <div className="space-y-2 border-t border-slate-800 pt-3">
          <div className="flex items-center justify-between">
            <span className="font-medium text-slate-300">Custom Metadata Fields</span>
            <button
              type="button"
              onClick={() =>
                setCustomFields((prev) => [
                  ...prev,
                  { id: crypto.randomUUID(), key: '', value: '' },
                ])
              }
              className="inline-flex items-center gap-1 text-xs text-indigo-300 hover:text-indigo-200"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Field</span>
            </button>
          </div>

          {customFields.length === 0 ? (
            <p className="text-[11px] text-slate-500">No custom metadata fields attached.</p>
          ) : (
            <div className="space-y-2">
              {customFields.map((entry) => (
                <div key={entry.id} className="grid grid-cols-[1fr_1.4fr_auto] gap-2 items-center">
                  <input
                    type="text"
                    aria-label="Custom metadata key"
                    value={entry.key}
                    onChange={(e) =>
                      setCustomFields((prev) =>
                        prev.map((row) =>
                          row.id === entry.id ? { ...row, key: e.target.value } : row,
                        ),
                      )
                    }
                    placeholder="Key (e.g. palette)"
                    className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none"
                  />
                  <input
                    type="text"
                    aria-label="Custom metadata value"
                    value={entry.value}
                    onChange={(e) =>
                      setCustomFields((prev) =>
                        prev.map((row) =>
                          row.id === entry.id ? { ...row, value: e.target.value } : row,
                        ),
                      )
                    }
                    placeholder="Value"
                    className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label="Remove custom metadata field"
                    onClick={() =>
                      setCustomFields((prev) => prev.filter((row) => row.id !== entry.id))
                    }
                    className="rounded-md border border-slate-700 bg-slate-900 p-1.5 text-slate-400 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={handleReset}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset</span>
          </button>
          <button
            type="submit"
            disabled={saving || !slug.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? 'Saving Metadata...' : 'Save Metadata'}</span>
          </button>
        </div>
      </form>
    </section>
  );
}
