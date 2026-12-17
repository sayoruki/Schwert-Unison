import type { AssetKind } from '../contracts/common.ts';
import type { IBlobStore } from '../storage/interfaces.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../storage/errors.ts';
import type { SqliteLibraryRepository } from '../storage/sqlite/SqliteLibraryRepository.ts';
import {
  type ArtworkCategory,
  ArtworkCategorySchema,
  CUSTOM_CATEGORIES_SETTING_KEY,
  type CreateCustomCategoryInput,
  CreateCustomCategoryInputSchema,
  mergeArtworkCategories,
  normalizeCategoryId,
} from './categories.ts';
import {
  type ArtworkCatalogItem,
  type ArtworkCatalogVersionSummary,
  type ArtworkDescriptiveMetadata,
  ArtworkDescriptiveMetadataSchema,
  getAssetMetaSettingKey,
} from './metadata.ts';

export function readCustomCategoriesFromSettings(settings: Record<string, unknown>): ArtworkCategory[] {
  const raw = settings[CUSTOM_CATEGORIES_SETTING_KEY];
  if (!Array.isArray(raw)) return [];
  const parsed: ArtworkCategory[] = [];
  for (const entry of raw) {
    const res = ArtworkCategorySchema.safeParse(entry);
    if (res.success) {
      parsed.push({ ...res.data, builtIn: false });
    }
  }
  return parsed;
}

export function saveCustomCategoryInSettings(
  repository: SqliteLibraryRepository,
  input: CreateCustomCategoryInput,
): StorageResult<{ category: ArtworkCategory; categories: ArtworkCategory[] }> {
  const parsed = CreateCustomCategoryInputSchema.safeParse(input);
  if (!parsed.success) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid custom artwork category payload',
      ),
    );
  }

  const normalizedId = normalizeCategoryId(parsed.data.id ?? parsed.data.label);
  if (!normalizedId) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        'Custom category identifier must contain at least one alphanumeric character',
      ),
    );
  }

  const settings = repository.getAllSettings();
  const existingCustom = readCustomCategoriesFromSettings(settings);
  const builtInConflict = mergeArtworkCategories([], []).find(
    (c) => c.builtIn && c.id === normalizedId,
  );
  if (builtInConflict) {
    return errResult(
      new StorageError(
        'IMMUTABLE_VERSION_CONFLICT',
        `Category "${normalizedId}" is already a built-in universal category`,
      ),
    );
  }

  const customConflict = existingCustom.find((c) => c.id === normalizedId);
  if (customConflict) {
    return errResult(
      new StorageError(
        'IMMUTABLE_VERSION_CONFLICT',
        `Custom category "${normalizedId}" already exists`,
      ),
    );
  }

  const nextCategory: ArtworkCategory = {
    id: normalizedId,
    label: parsed.data.label.trim(),
    defaultAssetKind: parsed.data.defaultAssetKind,
    description: parsed.data.description.trim(),
    builtIn: false,
  };

  const nextCustomList = [...existingCustom, nextCategory];
  repository.setSetting(CUSTOM_CATEGORIES_SETTING_KEY, nextCustomList);

  return okResult({
    category: nextCategory,
    categories: mergeArtworkCategories(nextCustomList),
  });
}

export function readDescriptiveMetadataFromSettings(
  settings: Record<string, unknown>,
  assetId: string,
  fallbackSlug: string,
  fallbackUpdatedAt: string,
): {
  displayName: string;
  description: string;
  sourceAttribution: string;
  customMetadata: Record<string, string>;
  updatedAt: string;
} {
  const raw = settings[getAssetMetaSettingKey(assetId)];
  const parsed = ArtworkDescriptiveMetadataSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      displayName: fallbackSlug,
      description: '',
      sourceAttribution: '',
      customMetadata: {},
      updatedAt: fallbackUpdatedAt,
    };
  }
  return {
    displayName: parsed.data.displayName?.trim() || fallbackSlug,
    description: parsed.data.description,
    sourceAttribution: parsed.data.sourceAttribution,
    customMetadata: parsed.data.customMetadata,
    updatedAt: parsed.data.updatedAt ?? fallbackUpdatedAt,
  };
}

export function writeDescriptiveMetadataInSettings(
  repository: SqliteLibraryRepository,
  assetId: string,
  metadata: ArtworkDescriptiveMetadata,
): {
  displayName?: string;
  description: string;
  sourceAttribution: string;
  customMetadata: Record<string, string>;
  updatedAt: string;
} {
  const validated = ArtworkDescriptiveMetadataSchema.parse({
    ...metadata,
    updatedAt: metadata.updatedAt ?? new Date().toISOString(),
  });
  const payload = {
    ...validated,
    updatedAt: validated.updatedAt ?? new Date().toISOString(),
  };
  repository.setSetting(getAssetMetaSettingKey(assetId), payload);
  return payload;
}

export async function buildArtworkCatalog(deps: {
  repository: SqliteLibraryRepository;
  blobStore: IBlobStore;
}): Promise<
  StorageResult<{
    items: ArtworkCatalogItem[];
    categories: ArtworkCategory[];
    availableTags: string[];
  }>
> {
  const assetsRes = await deps.repository.queryAssets({ limit: 1000 });
  if (!assetsRes.ok) return assetsRes;

  const settings = deps.repository.getAllSettings();
  const customCategories = readCustomCategoriesFromSettings(settings);
  const blobRefsBySha = new Map(deps.repository.listBlobRefs().map((r) => [r.sha256, r.role]));

  const discoveredCategories: string[] = [];
  const assetKindByCategory: Record<string, AssetKind> = {};
  const tagSet = new Set<string>();
  const items: ArtworkCatalogItem[] = [];

  for (const summary of assetsRes.value) {
    const assetRes = await deps.repository.getAssetById(summary.assetId);
    if (!assetRes.ok) return assetRes;
    const asset = assetRes.value;
    if (!asset) continue;

    discoveredCategories.push(asset.logicalCategory);
    if (!assetKindByCategory[asset.logicalCategory]) {
      assetKindByCategory[asset.logicalCategory] = asset.assetKind;
    }
    for (const tag of asset.tags) {
      tagSet.add(tag);
    }

    const versRes = await deps.repository.listVersions(asset.assetId);
    if (!versRes.ok) return versRes;
    const versions = versRes.value;

    const preferred =
      (asset.currentPreferredVersionId
        ? versions.find((v) => v.versionId === asset.currentPreferredVersionId)
        : undefined) ??
      (versions.length > 0 ? versions[versions.length - 1] : undefined) ??
      null;

    const rootOriginal =
      versions.find((v) => v.versionRelationships.versionClass === 'ORIGINAL') ??
      (versions.length > 0 ? versions[0] : null);

    const resolveBlobRole = async (sha: string): Promise<string | null> => {
      const fromDb = blobRefsBySha.get(sha);
      if (fromDb) return fromDb;
      const metaRes = await deps.blobStore.getBlobMetadata(sha);
      return metaRes.ok ? (metaRes.value?.role ?? null) : null;
    };

    const toCatalogVersionSummary = async (
      v: (typeof versions)[number] | null,
    ): Promise<ArtworkCatalogVersionSummary | null> => {
      if (!v) return null;
      return {
        versionId: v.versionId,
        semver: v.semver,
        alphaProfile: v.alphaProfile,
        versionClass: v.versionRelationships.versionClass,
        derivationOperation: v.versionRelationships.derivationOperation,
        parentVersionId: v.versionRelationships.parentVersionId,
        rootOriginalVersionId: v.versionRelationships.rootOriginalVersionId,
        sourceBlobSha256: v.versionRelationships.sourceBlobSha256,
        sourceFileOriginalName: v.versionRelationships.sourceFileOriginalName,
        authorId: v.versionRelationships.authorId,
        createdAt: v.versionRelationships.createdAt,
        notes: v.versionRelationships.notes,
        dimensions: v.metrics.originalSourceDimensions,
        blobRole: await resolveBlobRole(v.versionRelationships.sourceBlobSha256),
        technicalValidationStatus: v.records.technicalValidation.status,
        editorialApprovalStatus: v.records.editorialApproval.status,
      };
    };

    const preferredSummary = await toCatalogVersionSummary(preferred);
    const rootSummary = await toCatalogVersionSummary(rootOriginal);
    const descriptive = readDescriptiveMetadataFromSettings(
      settings,
      asset.assetId,
      asset.slug,
      asset.updatedAt,
    );

    const hasDerivedVersions = versions.some(
      (v) => v.versionRelationships.versionClass !== 'ORIGINAL',
    );
    const isPreferredDerived = Boolean(
      preferredSummary && preferredSummary.versionClass !== 'ORIGINAL',
    );

    items.push({
      asset: {
        assetId: asset.assetId,
        slug: asset.slug,
        assetKind: asset.assetKind,
        logicalCategory: asset.logicalCategory,
        currentPreferredVersionId: asset.currentPreferredVersionId,
        tags: asset.tags,
        createdAt: asset.createdAt,
        updatedAt: asset.updatedAt,
      },
      metadata: descriptive,
      preferredVersion: preferredSummary,
      rootOriginalVersion: rootSummary,
      versionCount: versions.length,
      hasDerivedVersions,
      isPreferredDerived,
    });
  }

  return okResult({
    items,
    categories: mergeArtworkCategories(customCategories, discoveredCategories, assetKindByCategory),
    availableTags: Array.from(tagSet).sort((a, b) => a.localeCompare(b)),
  });
}
