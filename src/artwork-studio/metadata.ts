import { z } from 'zod';
import {
  AlphaProfileSchema,
  AssetKindSchema,
  IsoTimestampSchema,
  NonEmptyIdSchema,
  Sha256HexSchema,
} from '../contracts/common.ts';

export const ASSET_META_SETTING_PREFIX = 'artwork_studio.asset_meta.';

export const ArtworkDescriptiveMetadataSchema = z.object({
  displayName: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(4000).default(''),
  sourceAttribution: z.string().max(1000).default(''),
  customMetadata: z
    .record(z.string().trim().min(1).max(64), z.string().max(1000))
    .default({}),
  updatedAt: IsoTimestampSchema.optional(),
});

export type ArtworkDescriptiveMetadata = z.infer<typeof ArtworkDescriptiveMetadataSchema>;

export const UpdateArtworkMetadataPayloadSchema = z.object({
  slug: z.string().trim().min(1).max(128).optional(),
  assetKind: AssetKindSchema.optional(),
  logicalCategory: NonEmptyIdSchema.optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  displayName: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(4000).optional(),
  sourceAttribution: z.string().max(1000).optional(),
  customMetadata: z.record(z.string().trim().min(1).max(64), z.string().max(1000)).optional(),
});

export type UpdateArtworkMetadataPayload = z.infer<typeof UpdateArtworkMetadataPayloadSchema>;

export interface ArtworkCatalogVersionSummary {
  versionId: string;
  semver: string;
  alphaProfile: z.infer<typeof AlphaProfileSchema>;
  versionClass: string;
  derivationOperation: string;
  parentVersionId: string | null;
  rootOriginalVersionId: string;
  sourceBlobSha256: string;
  sourceFileOriginalName: string;
  authorId: string;
  createdAt: string;
  notes?: string;
  dimensions: { width: number; height: number };
  blobRole: string | null;
  technicalValidationStatus: string;
  editorialApprovalStatus: string;
}

export interface ArtworkCatalogItem {
  asset: {
    assetId: string;
    slug: string;
    assetKind: z.infer<typeof AssetKindSchema>;
    logicalCategory: string;
    currentPreferredVersionId: string | null;
    tags: string[];
    createdAt: string;
    updatedAt: string;
  };
  metadata: {
    displayName: string;
    description: string;
    sourceAttribution: string;
    customMetadata: Record<string, string>;
    updatedAt: string;
  };
  preferredVersion: ArtworkCatalogVersionSummary | null;
  rootOriginalVersion: ArtworkCatalogVersionSummary | null;
  versionCount: number;
  hasDerivedVersions: boolean;
  isPreferredDerived: boolean;
}

export type ArtworkSortField =
  | 'updated_desc'
  | 'updated_asc'
  | 'name_asc'
  | 'name_desc'
  | 'dimensions_desc'
  | 'versions_desc';

export interface ArtworkBrowserFilter {
  search: string;
  category: string;
  tag: string;
  originFilter: 'all' | 'original_only' | 'has_derived';
  sort: ArtworkSortField;
}

export function getAssetMetaSettingKey(assetId: string): string {
  return `${ASSET_META_SETTING_PREFIX}${assetId}`;
}

export function normalizeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.slice(0, 128);
}

export function filterAndSortArtworkCatalog(
  items: readonly ArtworkCatalogItem[],
  filter: ArtworkBrowserFilter,
): ArtworkCatalogItem[] {
  const query = filter.search.trim().toLowerCase();
  const cat = filter.category.trim();
  const tag = filter.tag.trim();

  const filtered = items.filter((item) => {
    if (cat && cat !== 'all' && item.asset.logicalCategory !== cat) {
      return false;
    }
    if (tag && tag !== 'all' && !item.asset.tags.includes(tag)) {
      return false;
    }
    if (filter.originFilter === 'original_only' && item.hasDerivedVersions) {
      return false;
    }
    if (filter.originFilter === 'has_derived' && !item.hasDerivedVersions) {
      return false;
    }
    if (query) {
      const haystacks = [
        item.metadata.displayName,
        item.asset.slug,
        item.asset.assetId,
        item.asset.logicalCategory,
        item.metadata.description,
        item.metadata.sourceAttribution,
        ...item.asset.tags,
        ...Object.entries(item.metadata.customMetadata).flat(),
      ];
      const matches = haystacks.some((h) => h.toLowerCase().includes(query));
      if (!matches) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (filter.sort) {
      case 'updated_asc':
        return a.asset.updatedAt.localeCompare(b.asset.updatedAt);
      case 'name_asc':
        return a.metadata.displayName.localeCompare(b.metadata.displayName);
      case 'name_desc':
        return b.metadata.displayName.localeCompare(a.metadata.displayName);
      case 'dimensions_desc': {
        const areaA =
          (a.preferredVersion?.dimensions.width ?? 0) * (a.preferredVersion?.dimensions.height ?? 0);
        const areaB =
          (b.preferredVersion?.dimensions.width ?? 0) * (b.preferredVersion?.dimensions.height ?? 0);
        if (areaB !== areaA) return areaB - areaA;
        return b.asset.updatedAt.localeCompare(a.asset.updatedAt);
      }
      case 'versions_desc': {
        if (b.versionCount !== a.versionCount) return b.versionCount - a.versionCount;
        return b.asset.updatedAt.localeCompare(a.asset.updatedAt);
      }
      case 'updated_desc':
      default:
        return b.asset.updatedAt.localeCompare(a.asset.updatedAt);
    }
  });

  return sorted;
}

export const OptionalSourceAssetRefSchema = z.object({
  assetId: NonEmptyIdSchema,
  versionId: NonEmptyIdSchema,
  sourceBlobSha256: Sha256HexSchema.optional(),
});
