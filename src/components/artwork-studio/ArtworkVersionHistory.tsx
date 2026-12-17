import { Brush, Eye, GitBranch } from 'lucide-react';
import {
  type ArtworkDetailsPayload,
  type AssetVersionDetail,
  type ProvenanceReportPayload,
  formatShortTimestamp,
} from './types.ts';

export interface ArtworkVersionHistoryProps {
  details: ArtworkDetailsPayload;
  provenance: ProvenanceReportPayload | null;
  provenanceLoading: boolean;
  inspectedVersionId: string | null;
  onInspectVersion: (version: AssetVersionDetail) => void;
  onEditVersion: (version: AssetVersionDetail) => void;
}

export function ArtworkVersionHistory({
  details,
  provenance,
  provenanceLoading,
  inspectedVersionId,
  onInspectVersion,
  onEditVersion,
}: ArtworkVersionHistoryProps) {
  const versionBlobRoles = details.versionBlobRoles ?? {};
  const provById = new Map((provenance?.versions ?? []).map((p) => [p.versionId, p]));
  const versionSemverById = new Map(details.versions.map((v) => [v.versionId, v.semver]));

  const orderedVersions = [...details.versions].reverse();

  return (
    <section className="rounded-xl border border-slate-800 bg-[#111723] p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Version History & Provenance</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Every saved artwork change appends a new immutable version connected to its original root.
          </p>
        </div>
        <span className="font-mono tabular-nums text-xs text-slate-400">
          {details.versions.length} {details.versions.length === 1 ? 'version' : 'versions'}
        </span>
      </div>

      <ul className="space-y-2.5">
        {orderedVersions.map((ver) => {
          const isPreferred = details.asset.currentPreferredVersionId === ver.versionId;
          const isInspected = inspectedVersionId === ver.versionId;
          const isOriginal = ver.versionRelationships.versionClass === 'ORIGINAL';
          const blobRole = versionBlobRoles[ver.versionRelationships.sourceBlobSha256] ?? null;
          const prov = provById.get(ver.versionId);
          const dims = ver.metrics.originalSourceDimensions;
          const parentSemver = ver.versionRelationships.parentVersionId
            ? versionSemverById.get(ver.versionRelationships.parentVersionId)
            : null;
          const rootSemver = versionSemverById.get(ver.versionRelationships.rootOriginalVersionId);

          return (
            <li
              key={ver.versionId}
              className={`rounded-lg border p-3.5 space-y-2 text-xs transition-colors ${
                isInspected
                  ? 'border-indigo-500/70 bg-indigo-950/25'
                  : 'border-slate-800 bg-slate-950/60'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-white">v{ver.semver}</span>
                    <span className={isOriginal ? 'text-emerald-300 font-medium' : 'text-sky-300 font-medium'}>
                      {isOriginal ? 'Original Source' : ver.versionRelationships.versionClass}
                    </span>
                    {isPreferred && <span className="text-indigo-300 font-medium">· Preferred</span>}
                    {isInspected && <span className="text-slate-300">· Inspecting</span>}
                  </div>
                  <p className="font-mono text-[11px] text-slate-400 truncate">
                    {ver.versionRelationships.derivationOperation} · {dims.width}×{dims.height} px ·{' '}
                    {ver.alphaProfile}
                    {blobRole ? ` · ${blobRole}` : ''}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onInspectVersion(ver)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    <span>Inspect</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onEditVersion(ver)}
                    className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap"
                  >
                    <Brush className="h-3.5 w-3.5" />
                    <span>Derive Edit</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] text-slate-400">
                <p className="truncate">
                  Tech: <span className="font-mono text-slate-200">{ver.records.technicalValidation.status}</span>
                  <span aria-hidden="true"> · </span>
                  Editorial:{' '}
                  <span className="font-mono text-slate-200">{ver.records.editorialApproval.status}</span>
                </p>
                <p className="sm:text-right truncate">
                  {ver.versionRelationships.authorId} ·{' '}
                  {formatShortTimestamp(ver.versionRelationships.createdAt)}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400 font-mono">
                <span>
                  Root: {rootSemver ? `v${rootSemver}` : ver.versionRelationships.rootOriginalVersionId}
                </span>
                {ver.versionRelationships.parentVersionId && (
                  <span>
                    Parent:{' '}
                    {parentSemver ? `v${parentSemver}` : ver.versionRelationships.parentVersionId}
                  </span>
                )}
                <span>Blob: {ver.versionRelationships.sourceBlobSha256.slice(0, 12)}…</span>
              </div>

              {ver.versionRelationships.compositeSourceRefs.length > 0 && (
                <p className="text-[11px] text-indigo-300/90 font-mono">
                  Derived from library source:{' '}
                  {ver.versionRelationships.compositeSourceRefs
                    .map((r) => `${r.assetId} (${r.versionId})`)
                    .join(', ')}
                </p>
              )}

              {ver.versionRelationships.notes && (
                <p className="text-xs text-slate-300 border-t border-slate-800/80 pt-1.5">
                  {ver.versionRelationships.notes}
                </p>
              )}

              {prov && prov.lineageToRoot.length > 1 && (
                <p className="text-[11px] text-slate-500 font-mono truncate">
                  Lineage: {prov.lineageToRoot.map((id) => `v${versionSemverById.get(id) ?? id}`).join(' → ')}
                </p>
              )}
            </li>
          );
        })}
      </ul>

      <div className="border-t border-slate-800 pt-3 space-y-1.5 text-xs">
        <div className="flex items-center gap-1.5 font-medium text-slate-200">
          <GitBranch className="h-3.5 w-3.5 text-indigo-400" />
          <span>Downstream Dependents & Provenance Audit</span>
        </div>
        {provenanceLoading ? (
          <p className="text-slate-400">Loading provenance graph...</p>
        ) : !provenance ? (
          <p className="text-slate-400">Provenance summary unavailable.</p>
        ) : provenance.downstreamDependents.length === 0 ? (
          <p className="text-slate-400">
            No downstream Library assets reference versions of this artwork yet.
          </p>
        ) : (
          <ul className="space-y-1 font-mono text-[11px] text-slate-300">
            {provenance.downstreamDependents.map((dep, idx) => (
              <li key={`${dep.referencingAssetId}-${dep.referencingVersionId}-${idx}`}>
                {dep.referencingAssetId} ({dep.referencingVersionId}) ← {dep.referenceType} of{' '}
                {dep.targetVersionId}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
