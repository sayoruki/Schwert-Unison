import type {
  ArtworkCatalogItem,
  ArtworkCatalogVersionSummary,
  ArtworkCategory,
} from '../../artwork-studio/index.ts';
import type { AlphaProfile, AssetKind } from '../../contracts/common.ts';

export interface AssetVersionDetail {
  assetId: string;
  versionId: string;
  semver: string;
  alphaProfile: AlphaProfile;
  versionRelationships: {
    versionClass: string;
    derivationOperation: string;
    rootOriginalVersionId: string;
    parentVersionId: string | null;
    restoredFromVersionId: string | null;
    supersededByVersionId: string | null;
    compositeSourceRefs: Array<{ assetId: string; versionId: string }>;
    sourceFileOriginalName: string;
    sourceBlobSha256: string;
    authorId: string;
    createdAt: string;
    originalityAttestation: boolean;
    notes?: string;
  };
  metrics: {
    originalSourceDimensions: { width: number; height: number };
    logicalPixelGridDimensions?: { width: number; height: number } | null;
  };
  records: {
    technicalValidation: {
      status: string;
      validatorVersion: string;
      validatedAt: string | null;
    };
    editorialApproval: {
      status: string;
      reviewerId: string | null;
      decidedAt: string | null;
    };
    runtimeCompatibility: Record<string, { status: string }>;
    assetExportVerifications: Record<string, { status: string }>;
  };
}

export interface ArtworkDetailsPayload {
  asset: {
    assetId: string;
    slug: string;
    assetKind: AssetKind;
    logicalCategory: string;
    currentPreferredVersionId: string | null;
    tags: string[];
    createdAt: string;
    updatedAt: string;
  };
  preferredVersion: AssetVersionDetail | null;
  latestVersion: AssetVersionDetail | null;
  versions: AssetVersionDetail[];
  descriptiveMetadata?: {
    displayName: string;
    description: string;
    sourceAttribution: string;
    customMetadata: Record<string, string>;
    updatedAt: string;
  };
  versionBlobRoles?: Record<string, string | null>;
}

export interface ProvenanceReportPayload {
  assetId: string;
  slug: string;
  currentPreferredVersionId: string | null;
  versions: Array<{
    versionId: string;
    semver: string;
    versionClass: string;
    derivationOperation: string;
    rootOriginalVersionId: string;
    parentVersionId: string | null;
    restoredFromVersionId: string | null;
    supersededByVersionId: string | null;
    sourceBlobSha256: string;
    compositeSourceRefs: Array<{ assetId: string; versionId: string }>;
    assemblySourceRefs: Array<{ assetId: string; versionId: string }>;
    lineageToRoot: string[];
    missingLinks: string[];
  }>;
  downstreamDependents: Array<{
    referencingAssetId: string;
    referencingVersionId: string;
    referenceType: string;
    targetVersionId: string;
  }>;
}

export interface CatalogResponsePayload {
  ok: true;
  items: ArtworkCatalogItem[];
  categories: ArtworkCategory[];
  availableTags: string[];
}

export const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundColor: '#1e293b',
  backgroundImage:
    'linear-gradient(45deg, #334155 25%, transparent 25%), linear-gradient(-45deg, #334155 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #334155 75%), linear-gradient(-45deg, transparent 75%, #334155 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
};

export function formatShortTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export type { ArtworkCatalogItem, ArtworkCatalogVersionSummary, ArtworkCategory };
