import crypto from 'node:crypto';
import { normalizeSlug } from '../artwork-studio/index.ts';
import { writeDescriptiveMetadataInSettings } from '../artwork-studio/serverCatalog.ts';
import type { AlphaProfile, AssetKind } from '../contracts/common.ts';
import {
  type AssetVersion,
  AssetVersionSchema,
  type UniversalAsset,
} from '../contracts/asset.ts';
import { LibraryWorkflowService } from '../library/LibraryWorkflowService.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../storage/errors.ts';
import type { LocalFsBlobStore } from '../storage/fs/LocalFsBlobStore.ts';
import { computeSha256Hex, hasPngSignature, parsePngDimensions } from '../storage/sha256.ts';
import type { SqliteLibraryRepository } from '../storage/sqlite/SqliteLibraryRepository.ts';
import type { PixelBuffer } from '../pixel-editor/types.ts';
import {
  composeLayerBuffers,
  extractPixelRegion,
  generateUniqueLayerId,
} from './operations.ts';
import { decodePngBytesNode, encodePixelBufferToPngNode } from './pngNode.ts';
import { evaluateLayerProjectQA } from './qa.ts';
import {
  LAYER_PROJECT_SETTING_PREFIX,
  type LayerBlendMode,
  type LayerProjectRecord,
  LayerProjectRecordSchema,
  type LayerQAReport,
  type LayerReconstructionStatus,
  type StudioLayerRecord,
  type TechnicalLayerType,
  getLayerProjectSettingKey,
} from './types.ts';

export interface LayerServerDeps {
  repository: SqliteLibraryRepository;
  blobStore: LocalFsBlobStore;
}

export function listLayerProjectsFromSettings(
  repository: SqliteLibraryRepository,
): LayerProjectRecord[] {
  const settings = repository.getAllSettings();
  const out: LayerProjectRecord[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(LAYER_PROJECT_SETTING_PREFIX)) continue;
    const parsed = LayerProjectRecordSchema.safeParse(value);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

export function getLayerProjectFromSettings(
  repository: SqliteLibraryRepository,
  projectId: string,
): StorageResult<LayerProjectRecord> {
  const settings = repository.getAllSettings();
  const raw = settings[getLayerProjectSettingKey(projectId)];
  if (!raw) {
    return errResult(
      new StorageError('ASSET_NOT_FOUND', `Layer Studio project "${projectId}" not found`),
    );
  }
  const parsed = LayerProjectRecordSchema.safeParse(raw);
  if (!parsed.success) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        `Layer Studio project "${projectId}" failed schema validation`,
      ),
    );
  }
  return okResult(parsed.data);
}

export function persistLayerProjectInSettings(
  repository: SqliteLibraryRepository,
  project: LayerProjectRecord,
): StorageResult<LayerProjectRecord> {
  const parsed = LayerProjectRecordSchema.safeParse(project);
  if (!parsed.success) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid Layer Studio project payload',
      ),
    );
  }
  repository.setSetting(getLayerProjectSettingKey(parsed.data.projectId), parsed.data);
  return okResult(parsed.data);
}

async function storeLayerPngBlob(
  deps: LayerServerDeps,
  pngBytes: Uint8Array,
  role: 'DERIVED_LAYER' | 'CANONICAL_ARTWORK' = 'DERIVED_LAYER',
): Promise<StorageResult<{ sha256: string; width: number; height: number }>> {
  const dims = parsePngDimensions(pngBytes);
  if (!hasPngSignature(pngBytes) || !dims) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        'Payload must carry a valid PNG file signature and IHDR dimensions',
      ),
    );
  }
  const putRes = await deps.blobStore.putImmutableBlob({
    bytes: pngBytes,
    mimeType: 'image/png',
    role,
  });
  if (!putRes.ok) return putRes;

  deps.repository.upsertBlobRef({
    sha256: putRes.value.sha256,
    byteLength: putRes.value.byteLength,
    mimeType: putRes.value.metadata.mimeType,
    role: putRes.value.metadata.role,
    createdAt: putRes.value.metadata.createdAt,
  });

  return okResult({
    sha256: putRes.value.sha256,
    width: dims.width,
    height: dims.height,
  });
}

export async function createLayerProject(
  deps: LayerServerDeps,
  input: {
    title?: string;
    sourceAssetId?: string;
    sourceVersionId?: string;
    width?: number;
    height?: number;
    declaredDirections?: string[];
  },
): Promise<StorageResult<LayerProjectRecord>> {
  const now = new Date().toISOString();
  const projectId = `lproj-${crypto.randomUUID()}`;
  const directions =
    input.declaredDirections && input.declaredDirections.length > 0
      ? Array.from(new Set(['NONE', ...input.declaredDirections]))
      : ['NONE'];

  if (input.sourceAssetId) {
    const assetRes = await deps.repository.getAssetById(input.sourceAssetId);
    if (!assetRes.ok) return assetRes;
    if (!assetRes.value) {
      return errResult(
        new StorageError('ASSET_NOT_FOUND', `Source asset "${input.sourceAssetId}" not found`),
      );
    }

    const versRes = await deps.repository.listVersions(input.sourceAssetId);
    if (!versRes.ok) return versRes;
    const targetVer =
      (input.sourceVersionId
        ? versRes.value.find((v) => v.versionId === input.sourceVersionId)
        : undefined) ??
      (assetRes.value.currentPreferredVersionId
        ? versRes.value.find((v) => v.versionId === assetRes.value!.currentPreferredVersionId)
        : undefined) ??
      versRes.value[versRes.value.length - 1];

    if (!targetVer) {
      return errResult(
        new StorageError(
          'VERSION_NOT_FOUND',
          `No source version found for asset "${input.sourceAssetId}"`,
        ),
      );
    }

    const sourceSha = targetVer.versionRelationships.sourceBlobSha256;
    const blobRes = await deps.blobStore.getBlob(sourceSha);
    if (!blobRes.ok) return blobRes;

    const dims = parsePngDimensions(blobRes.value.bytes) ?? targetVer.metrics.originalSourceDimensions;
    const baseLayerId = 'layer-source-base';

    const baseLayer: StudioLayerRecord = {
      layerId: baseLayerId,
      name: `${assetRes.value.slug} (Source)`,
      logicalCategory: assetRes.value.logicalCategory,
      technicalLayerType: 'base_artwork',
      visible: true,
      opacity: 1,
      blendMode: 'normal',
      zOrder: 0,
      directionalZOverrides: {},
      position: { x: 0, y: 0 },
      alignment: { anchorX: 0, anchorY: 0, snapToGrid: true },
      canvasDimensions: dims,
      pixelDimensions: dims,
      alphaProfile: targetVer.alphaProfile,
      parentLayerId: null,
      attachments: [],
      maskInfo: { enabled: false, mode: 'none', cutoutRects: [] },
      reconstructionStatus: 'not_needed',
      workingBlobSha256: sourceSha,
      provenance: {
        sourceAssetId: assetRes.value.assetId,
        sourceVersionId: targetVer.versionId,
        parentVersionId: targetVer.versionId,
        rootOriginalVersionId: targetVer.versionRelationships.rootOriginalVersionId,
        derivationOperation: 'layer_separation',
        sourceRegion: { x: 0, y: 0, width: dims.width, height: dims.height },
        reconstructedRegions: [],
        intentionalCutouts: [],
        intentionalDetails: [],
        sourceBlobSha256: sourceSha,
        persistedAssetId: assetRes.value.assetId,
        persistedVersionId: targetVer.versionId,
        persistedBlobRole:
          blobRes.value.metadata.role === 'CANONICAL_ARTWORK'
            ? 'CANONICAL_ARTWORK'
            : blobRes.value.metadata.role === 'DERIVED_LAYER'
              ? 'DERIVED_LAYER'
              : 'ORIGINAL',
      },
      notes: `Seeded non-destructively from ${assetRes.value.slug} v${targetVer.semver}`,
      createdAt: now,
      updatedAt: now,
    };

    const project: LayerProjectRecord = {
      projectId,
      title: input.title?.trim() || `${assetRes.value.slug} Layers`,
      sourceAssetId: assetRes.value.assetId,
      sourceVersionId: targetVer.versionId,
      canvasDimensions: dims,
      activeDirectionKey: 'NONE',
      declaredDirections: directions,
      layers: [baseLayer],
      qaReport: null,
      editorialStatus: 'PENDING',
      createdAt: now,
      updatedAt: now,
    };

    return persistLayerProjectInSettings(deps.repository, project);
  }

  const width = input.width ?? 64;
  const height = input.height ?? 64;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 2048 || height > 2048) {
    return errResult(
      new StorageError('VALIDATION_CONTRACT_ERROR', 'Canvas width and height must be integers between 1 and 2048'),
    );
  }

  const emptyBuf: PixelBuffer = {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  };
  const pngBytes = encodePixelBufferToPngNode(emptyBuf);
  const stored = await storeLayerPngBlob(deps, pngBytes, 'DERIVED_LAYER');
  if (!stored.ok) return stored;

  const baseLayer: StudioLayerRecord = {
    layerId: 'layer-1',
    name: 'Layer 1',
    logicalCategory: 'effects_and_misc',
    technicalLayerType: 'manual_paint',
    visible: true,
    opacity: 1,
    blendMode: 'normal',
    zOrder: 0,
    directionalZOverrides: {},
    position: { x: 0, y: 0 },
    alignment: { anchorX: 0, anchorY: 0, snapToGrid: true },
    canvasDimensions: { width, height },
    pixelDimensions: { width, height },
    alphaProfile: 'binary_pixel_art',
    parentLayerId: null,
    attachments: [],
    maskInfo: { enabled: false, mode: 'none', cutoutRects: [] },
    reconstructionStatus: 'not_needed',
    workingBlobSha256: stored.value.sha256,
    provenance: {
      sourceAssetId: null,
      sourceVersionId: null,
      parentVersionId: null,
      rootOriginalVersionId: null,
      derivationOperation: 'upload',
      sourceRegion: null,
      reconstructedRegions: [],
      intentionalCutouts: [],
      intentionalDetails: [],
      sourceBlobSha256: stored.value.sha256,
      persistedAssetId: null,
      persistedVersionId: null,
      persistedBlobRole: null,
    },
    notes: 'Blank transparent working layer',
    createdAt: now,
    updatedAt: now,
  };

  const project: LayerProjectRecord = {
    projectId,
    title: input.title?.trim() || `Layer Project (${width}x${height})`,
    sourceAssetId: null,
    sourceVersionId: null,
    canvasDimensions: { width, height },
    activeDirectionKey: 'NONE',
    declaredDirections: directions,
    layers: [baseLayer],
    qaReport: null,
    editorialStatus: 'PENDING',
    createdAt: now,
    updatedAt: now,
  };

  return persistLayerProjectInSettings(deps.repository, project);
}

export async function createManualLayerInProject(
  deps: LayerServerDeps,
  projectId: string,
  input: {
    name: string;
    logicalCategory: string;
    technicalLayerType?: TechnicalLayerType;
    width?: number;
    height?: number;
    alphaProfile?: AlphaProfile;
    blendMode?: LayerBlendMode;
    position?: { x: number; y: number };
    reconstructionStatus?: LayerReconstructionStatus;
    notes?: string;
    pngBytes?: Uint8Array;
  },
): Promise<StorageResult<{ project: LayerProjectRecord; layer: StudioLayerRecord }>> {
  const projRes = getLayerProjectFromSettings(deps.repository, projectId);
  if (!projRes.ok) return projRes;
  const project = projRes.value;

  const width = input.width ?? project.canvasDimensions.width;
  const height = input.height ?? project.canvasDimensions.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 2048 || height > 2048) {
    return errResult(
      new StorageError('VALIDATION_CONTRACT_ERROR', 'Layer dimensions must be integers between 1 and 2048'),
    );
  }

  const pngBytes =
    input.pngBytes ??
    encodePixelBufferToPngNode({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    });

  const stored = await storeLayerPngBlob(deps, pngBytes, 'DERIVED_LAYER');
  if (!stored.ok) return stored;

  let rootOriginalVersionId: string | null = null;
  if (project.sourceAssetId && project.sourceVersionId) {
    const srcVerRes = await deps.repository.getVersion(project.sourceAssetId, project.sourceVersionId);
    if (srcVerRes.ok && srcVerRes.value) {
      rootOriginalVersionId = srcVerRes.value.versionRelationships.rootOriginalVersionId;
    }
  }

  const now = new Date().toISOString();
  const maxZ = project.layers.reduce((m, l) => Math.max(m, l.zOrder), -10);
  const layerId = generateUniqueLayerId(input.name || 'layer', project.layers);

  const isReconstruction =
    input.technicalLayerType === 'reconstructed_surface' ||
    input.reconstructionStatus === 'pending' ||
    input.reconstructionStatus === 'in_progress' ||
    input.reconstructionStatus === 'reconstructed';

  const layer: StudioLayerRecord = {
    layerId,
    name: input.name.trim(),
    logicalCategory: input.logicalCategory,
    technicalLayerType: input.technicalLayerType ?? 'manual_paint',
    visible: true,
    opacity: 1,
    blendMode: input.blendMode ?? 'normal',
    zOrder: maxZ + 10,
    directionalZOverrides: {},
    position: input.position ?? { x: 0, y: 0 },
    alignment: { anchorX: 0, anchorY: 0, snapToGrid: true },
    canvasDimensions: project.canvasDimensions,
    pixelDimensions: { width: stored.value.width, height: stored.value.height },
    alphaProfile: input.alphaProfile ?? 'binary_pixel_art',
    parentLayerId: null,
    attachments: [],
    maskInfo: { enabled: false, mode: 'none', cutoutRects: [] },
    reconstructionStatus: input.reconstructionStatus ?? 'not_needed',
    workingBlobSha256: stored.value.sha256,
    provenance: {
      sourceAssetId: project.sourceAssetId,
      sourceVersionId: project.sourceVersionId,
      parentVersionId: project.sourceVersionId,
      rootOriginalVersionId,
      derivationOperation: isReconstruction ? 'occluded_reconstruction' : project.sourceVersionId ? 'layer_separation' : 'upload',
      sourceRegion: null,
      reconstructedRegions: [],
      intentionalCutouts: [],
      intentionalDetails: [],
      sourceBlobSha256: stored.value.sha256,
      persistedAssetId: null,
      persistedVersionId: null,
      persistedBlobRole: null,
    },
    notes: input.notes ?? '',
    createdAt: now,
    updatedAt: now,
  };

  const nextProject: LayerProjectRecord = {
    ...project,
    layers: [...project.layers, layer],
    updatedAt: now,
  };
  const saved = persistLayerProjectInSettings(deps.repository, nextProject);
  if (!saved.ok) return saved;
  return okResult({ project: saved.value, layer });
}

export async function extractRegionIntoLayer(
  deps: LayerServerDeps,
  projectId: string,
  input: {
    sourceLayerId: string;
    rect: { x: number; y: number; width: number; height: number };
    newLayerName: string;
    logicalCategory: string;
    technicalLayerType?: TechnicalLayerType;
    clearFromSourceLayer?: boolean;
    createUnderlayReconstructionLayer?: boolean;
    reconstructionLabel?: string;
    notes?: string;
  },
): Promise<
  StorageResult<{
    project: LayerProjectRecord;
    extractedLayer: StudioLayerRecord;
    reconstructionLayer: StudioLayerRecord | null;
  }>
> {
  const projRes = getLayerProjectFromSettings(deps.repository, projectId);
  if (!projRes.ok) return projRes;
  const project = projRes.value;

  const sourceLayer = project.layers.find((l) => l.layerId === input.sourceLayerId);
  if (!sourceLayer) {
    return errResult(
      new StorageError('ASSET_NOT_FOUND', `Source layer "${input.sourceLayerId}" not found in project`),
    );
  }
  if (!sourceLayer.workingBlobSha256) {
    return errResult(
      new StorageError('BLOB_NOT_FOUND', `Source layer "${sourceLayer.name}" has no image blob`),
    );
  }

  const blobRes = await deps.blobStore.getBlob(sourceLayer.workingBlobSha256);
  if (!blobRes.ok) return blobRes;

  let sourceBuffer: PixelBuffer;
  try {
    sourceBuffer = decodePngBytesNode(blobRes.value.bytes);
  } catch (err) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        `Unable to decode source layer PNG: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }

  let extraction;
  try {
    extraction = extractPixelRegion(sourceBuffer, input.rect, {
      sourcePosition: sourceLayer.position,
      clearSourceRegion: Boolean(input.clearFromSourceLayer),
    });
  } catch (err) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        err instanceof Error ? err.message : 'Invalid extraction rectangle',
      ),
    );
  }

  const extractedPng = encodePixelBufferToPngNode(extraction.extractedBuffer);
  const extractedStored = await storeLayerPngBlob(deps, extractedPng, 'DERIVED_LAYER');
  if (!extractedStored.ok) return extractedStored;

  let nextSourceWorkingSha = sourceLayer.workingBlobSha256;
  if (input.clearFromSourceLayer) {
    const updatedSourcePng = encodePixelBufferToPngNode(extraction.updatedSourceBuffer);
    const updatedStored = await storeLayerPngBlob(deps, updatedSourcePng, 'DERIVED_LAYER');
    if (!updatedStored.ok) return updatedStored;
    nextSourceWorkingSha = updatedStored.value.sha256;
  }

  const now = new Date().toISOString();
  const maxZ = project.layers.reduce((m, l) => Math.max(m, l.zOrder), 0);
  const extractedLayerId = generateUniqueLayerId(input.newLayerName, project.layers);

  const srcAssetId = sourceLayer.provenance.sourceAssetId ?? project.sourceAssetId;
  const srcVersionId = sourceLayer.provenance.sourceVersionId ?? project.sourceVersionId;
  let rootOriginalVersionId = sourceLayer.provenance.rootOriginalVersionId;
  if (!rootOriginalVersionId && srcAssetId && srcVersionId) {
    const verRes = await deps.repository.getVersion(srcAssetId, srcVersionId);
    if (verRes.ok && verRes.value) {
      rootOriginalVersionId = verRes.value.versionRelationships.rootOriginalVersionId;
    }
  }

  const extractedLayer: StudioLayerRecord = {
    layerId: extractedLayerId,
    name: input.newLayerName.trim(),
    logicalCategory: input.logicalCategory,
    technicalLayerType: input.technicalLayerType ?? 'extracted_region',
    visible: true,
    opacity: 1,
    blendMode: 'normal',
    zOrder: maxZ + 10,
    directionalZOverrides: {},
    position: extraction.canvasPosition,
    alignment: { anchorX: 0, anchorY: 0, snapToGrid: true },
    canvasDimensions: project.canvasDimensions,
    pixelDimensions: {
      width: extraction.extractedRect.width,
      height: extraction.extractedRect.height,
    },
    alphaProfile: sourceLayer.alphaProfile,
    parentLayerId: sourceLayer.layerId,
    attachments: [],
    maskInfo: { enabled: false, mode: 'none', cutoutRects: [] },
    reconstructionStatus: 'not_needed',
    workingBlobSha256: extractedStored.value.sha256,
    provenance: {
      sourceAssetId: srcAssetId,
      sourceVersionId: srcVersionId,
      parentVersionId: srcVersionId,
      rootOriginalVersionId,
      derivationOperation: 'extract_region',
      sourceRegion: extraction.extractedRect,
      reconstructedRegions: [],
      intentionalCutouts: [],
      intentionalDetails: [],
      sourceBlobSha256: extractedStored.value.sha256,
      persistedAssetId: null,
      persistedVersionId: null,
      persistedBlobRole: null,
    },
    notes:
      input.notes ??
      `Extracted region (${extraction.extractedRect.x},${extraction.extractedRect.y} ${extraction.extractedRect.width}x${extraction.extractedRect.height}) from "${sourceLayer.name}"`,
    createdAt: now,
    updatedAt: now,
  };

  let updatedLayers = project.layers.map((l) =>
    l.layerId === sourceLayer.layerId && input.clearFromSourceLayer
      ? {
          ...l,
          workingBlobSha256: nextSourceWorkingSha,
          provenance: {
            ...l.provenance,
            derivationOperation: 'layer_separation' as const,
          },
          updatedAt: now,
        }
      : l,
  );
  updatedLayers = [...updatedLayers, extractedLayer];

  let reconstructionLayer: StudioLayerRecord | null = null;
  if (input.createUnderlayReconstructionLayer) {
    const reconBuf: PixelBuffer = {
      width: extraction.extractedRect.width,
      height: extraction.extractedRect.height,
      data: new Uint8ClampedArray(extraction.extractedRect.width * extraction.extractedRect.height * 4),
    };
    const reconPng = encodePixelBufferToPngNode(reconBuf);
    const reconStored = await storeLayerPngBlob(deps, reconPng, 'DERIVED_LAYER');
    if (!reconStored.ok) return reconStored;

    const reconId = generateUniqueLayerId(`${input.newLayerName}-underlay`, updatedLayers);
    reconstructionLayer = {
      layerId: reconId,
      name: input.reconstructionLabel?.trim() || `${input.newLayerName.trim()} Underlying Surface`,
      logicalCategory: sourceLayer.logicalCategory,
      technicalLayerType: 'reconstructed_surface',
      visible: true,
      opacity: 1,
      blendMode: 'normal',
      zOrder: Math.max(0, sourceLayer.zOrder + 5),
      directionalZOverrides: {},
      position: extraction.canvasPosition,
      alignment: { anchorX: 0, anchorY: 0, snapToGrid: true },
      canvasDimensions: project.canvasDimensions,
      pixelDimensions: {
        width: extraction.extractedRect.width,
        height: extraction.extractedRect.height,
      },
      alphaProfile: sourceLayer.alphaProfile,
      parentLayerId: sourceLayer.layerId,
      attachments: [],
      maskInfo: { enabled: false, mode: 'none', cutoutRects: [] },
      reconstructionStatus: 'pending',
      workingBlobSha256: reconStored.value.sha256,
      provenance: {
        sourceAssetId: srcAssetId,
        sourceVersionId: srcVersionId,
        parentVersionId: srcVersionId,
        rootOriginalVersionId,
        derivationOperation: 'occluded_reconstruction',
        sourceRegion: extraction.extractedRect,
        reconstructedRegions: [
          {
            regionId: `recon-${crypto.randomUUID().slice(0, 8)}`,
            label: `Hidden region behind ${input.newLayerName.trim()}`,
            rect: {
              x: 0,
              y: 0,
              width: extraction.extractedRect.width,
              height: extraction.extractedRect.height,
            },
            directionKey: project.activeDirectionKey || 'NONE',
            note: 'Region revealed after separating occluding artwork; paint in Pixel Editor or mark intentional cutout.',
          },
        ],
        intentionalCutouts: [],
        intentionalDetails: [],
        sourceBlobSha256: reconStored.value.sha256,
        persistedAssetId: null,
        persistedVersionId: null,
        persistedBlobRole: null,
      },
      notes: `Reconstruction target for region occluded by "${input.newLayerName.trim()}"`,
      createdAt: now,
      updatedAt: now,
    };
    updatedLayers = [...updatedLayers, reconstructionLayer];
  }

  const nextProject: LayerProjectRecord = {
    ...project,
    layers: updatedLayers,
    updatedAt: now,
  };
  const saved = persistLayerProjectInSettings(deps.repository, nextProject);
  if (!saved.ok) return saved;
  return okResult({
    project: saved.value,
    extractedLayer,
    reconstructionLayer,
  });
}

export async function duplicateLayerInProject(
  deps: LayerServerDeps,
  projectId: string,
  layerId: string,
): Promise<StorageResult<{ project: LayerProjectRecord; layer: StudioLayerRecord }>> {
  const projRes = getLayerProjectFromSettings(deps.repository, projectId);
  if (!projRes.ok) return projRes;
  const project = projRes.value;

  const source = project.layers.find((l) => l.layerId === layerId);
  if (!source) {
    return errResult(new StorageError('ASSET_NOT_FOUND', `Layer "${layerId}" not found`));
  }

  const now = new Date().toISOString();
  const nextId = generateUniqueLayerId(`${source.layerId}-copy`, project.layers);
  const copy: StudioLayerRecord = {
    ...source,
    layerId: nextId,
    name: `${source.name} Copy`,
    zOrder: source.zOrder + 1,
    parentLayerId: source.layerId,
    provenance: {
      ...source.provenance,
      persistedAssetId: null,
      persistedVersionId: null,
      persistedBlobRole: null,
    },
    createdAt: now,
    updatedAt: now,
  };

  const nextProject: LayerProjectRecord = {
    ...project,
    layers: [...project.layers, copy],
    updatedAt: now,
  };
  const saved = persistLayerProjectInSettings(deps.repository, nextProject);
  if (!saved.ok) return saved;
  return okResult({ project: saved.value, layer: copy });
}

export async function updateLayerPixelsInProject(
  deps: LayerServerDeps,
  projectId: string,
  layerId: string,
  input: {
    pngBytes: Uint8Array;
    alphaProfile?: AlphaProfile;
    reconstructionStatus?: LayerReconstructionStatus;
    derivationOperation?: 'pixel_edit' | 'occluded_reconstruction' | 'layer_separation';
    notes?: string;
  },
): Promise<StorageResult<{ project: LayerProjectRecord; layer: StudioLayerRecord }>> {
  const projRes = getLayerProjectFromSettings(deps.repository, projectId);
  if (!projRes.ok) return projRes;
  const project = projRes.value;

  const existing = project.layers.find((l) => l.layerId === layerId);
  if (!existing) {
    return errResult(new StorageError('ASSET_NOT_FOUND', `Layer "${layerId}" not found`));
  }

  const stored = await storeLayerPngBlob(deps, input.pngBytes, 'DERIVED_LAYER');
  if (!stored.ok) return stored;

  const now = new Date().toISOString();
  const nextStatus =
    input.reconstructionStatus ??
    (existing.reconstructionStatus === 'pending' || existing.reconstructionStatus === 'in_progress'
      ? 'reconstructed'
      : existing.reconstructionStatus);

  const nextOp =
    input.derivationOperation ??
    (existing.technicalLayerType === 'reconstructed_surface' ||
    nextStatus === 'reconstructed'
      ? 'occluded_reconstruction'
      : existing.provenance.derivationOperation === 'upload'
        ? 'pixel_edit'
        : existing.provenance.derivationOperation);

  const updatedLayer: StudioLayerRecord = {
    ...existing,
    pixelDimensions: { width: stored.value.width, height: stored.value.height },
    alphaProfile: input.alphaProfile ?? existing.alphaProfile,
    reconstructionStatus: nextStatus,
    workingBlobSha256: stored.value.sha256,
    provenance: {
      ...existing.provenance,
      derivationOperation: nextOp,
      sourceBlobSha256: stored.value.sha256,
    },
    notes: input.notes ?? existing.notes,
    updatedAt: now,
  };

  const nextProject: LayerProjectRecord = {
    ...project,
    layers: project.layers.map((l) => (l.layerId === layerId ? updatedLayer : l)),
    updatedAt: now,
  };
  const saved = persistLayerProjectInSettings(deps.repository, nextProject);
  if (!saved.ok) return saved;
  return okResult({ project: saved.value, layer: updatedLayer });
}

export function deleteWorkingLayerFromProject(
  deps: LayerServerDeps,
  projectId: string,
  layerId: string,
): StorageResult<LayerProjectRecord> {
  const projRes = getLayerProjectFromSettings(deps.repository, projectId);
  if (!projRes.ok) return projRes;
  const project = projRes.value;

  if (!project.layers.some((l) => l.layerId === layerId)) {
    return errResult(new StorageError('ASSET_NOT_FOUND', `Layer "${layerId}" not found`));
  }

  // Only removes from the working composition; NEVER deletes persisted Library assets or protected blobs.
  const nextProject: LayerProjectRecord = {
    ...project,
    layers: project.layers.filter((l) => l.layerId !== layerId),
    updatedAt: new Date().toISOString(),
  };
  return persistLayerProjectInSettings(deps.repository, nextProject);
}

export async function runAndPersistLayerQA(
  deps: LayerServerDeps,
  projectId: string,
  options?: { qaConfig?: Partial<LayerProjectRecord['qaConfig']> },
): Promise<StorageResult<{ project: LayerProjectRecord; qaReport: LayerQAReport }>> {
  const projRes = getLayerProjectFromSettings(deps.repository, projectId);
  if (!projRes.ok) return projRes;
  const project = projRes.value;

  const buffersByLayerId: Record<string, PixelBuffer | null> = {};
  const blobIntegrityBySha: Record<string, { exists: boolean; valid: boolean }> = {};
  const existingVersionLookup: Record<string, boolean> = {};

  for (const layer of project.layers) {
    if (layer.workingBlobSha256) {
      const integrity = await deps.blobStore.verifyBlobIntegrity(layer.workingBlobSha256);
      blobIntegrityBySha[layer.workingBlobSha256] = integrity.ok
        ? { exists: integrity.value.exists, valid: integrity.value.valid }
        : { exists: false, valid: false };

      if (integrity.ok && integrity.value.exists && integrity.value.valid) {
        const readRes = await deps.blobStore.getBlob(layer.workingBlobSha256);
        if (readRes.ok) {
          try {
            buffersByLayerId[layer.layerId] = decodePngBytesNode(readRes.value.bytes);
          } catch {
            buffersByLayerId[layer.layerId] = null;
          }
        }
      }
    }
    if (layer.provenance.sourceBlobSha256 && !blobIntegrityBySha[layer.provenance.sourceBlobSha256]) {
      const integrity = await deps.blobStore.verifyBlobIntegrity(layer.provenance.sourceBlobSha256);
      blobIntegrityBySha[layer.provenance.sourceBlobSha256] = integrity.ok
        ? { exists: integrity.value.exists, valid: integrity.value.valid }
        : { exists: false, valid: false };
    }

    if (layer.provenance.sourceAssetId && layer.provenance.sourceVersionId) {
      const key = `${layer.provenance.sourceAssetId}:${layer.provenance.sourceVersionId}`;
      const verRes = await deps.repository.getVersion(
        layer.provenance.sourceAssetId,
        layer.provenance.sourceVersionId,
      );
      existingVersionLookup[key] = Boolean(verRes.ok && verRes.value);
    }
  }

  const qaReport = evaluateLayerProjectQA({
    project,
    buffersByLayerId,
    blobIntegrityBySha,
    existingVersionLookup,
    qaConfig: options?.qaConfig,
  });

  const nextProject: LayerProjectRecord = {
    ...project,
    qaConfig: options?.qaConfig
      ? { ...(project.qaConfig ?? {}), ...options.qaConfig } as LayerProjectRecord['qaConfig']
      : project.qaConfig,
    qaReport,
    updatedAt: new Date().toISOString(),
  };
  const saved = persistLayerProjectInSettings(deps.repository, nextProject);
  if (!saved.ok) return saved;
  return okResult({ project: saved.value, qaReport });
}

export async function saveLayerToLibrary(
  deps: LayerServerDeps,
  projectId: string,
  layerId: string,
  input: {
    slug?: string;
    displayName?: string;
    assetKind?: AssetKind;
    logicalCategory?: string;
    tags?: string[];
    description?: string;
    sourceAttribution?: string;
    notes?: string;
    saveMode?: 'auto' | 'new_asset' | 'append_version';
  },
): Promise<
  StorageResult<{
    asset: UniversalAsset;
    version: AssetVersion;
    project: LayerProjectRecord;
  }>
> {
  const projRes = getLayerProjectFromSettings(deps.repository, projectId);
  if (!projRes.ok) return projRes;
  const project = projRes.value;

  const layer = project.layers.find((l) => l.layerId === layerId);
  if (!layer) {
    return errResult(new StorageError('ASSET_NOT_FOUND', `Layer "${layerId}" not found`));
  }
  if (!layer.workingBlobSha256) {
    return errResult(new StorageError('BLOB_NOT_FOUND', `Layer "${layer.name}" has no stored PNG blob`));
  }

  const blobRes = await deps.blobStore.getBlob(layer.workingBlobSha256);
  if (!blobRes.ok) return blobRes;
  const pngBytes = blobRes.value.bytes;
  if (computeSha256Hex(pngBytes) !== layer.workingBlobSha256) {
    return errResult(
      new StorageError('CHECKSUM_MISMATCH', `Working layer blob ${layer.workingBlobSha256} failed SHA-256 verification`),
    );
  }

  const workflow = new LibraryWorkflowService({
    repository: deps.repository,
    blobStore: deps.blobStore,
  });

  const logicalCategory = input.logicalCategory ?? layer.logicalCategory;
  const assetKind: AssetKind = input.assetKind ?? 'character_part';
  const tags = Array.from(new Set([...(input.tags ?? []), 'derived-layer', logicalCategory]));

  const srcAssetId = layer.provenance.sourceAssetId ?? project.sourceAssetId;
  const srcVersionId = layer.provenance.sourceVersionId ?? project.sourceVersionId;
  let sourceRef: {
    assetId: string;
    versionId: string;
    rootOriginalVersionId: string;
    sourceRegion?: { x: number; y: number; width: number; height: number } | null;
  } | null = null;

  if (srcAssetId && srcVersionId) {
    const srcVerRes = await deps.repository.getVersion(srcAssetId, srcVersionId);
    if (!srcVerRes.ok) return srcVerRes;
    if (!srcVerRes.value) {
      return errResult(
        new StorageError('VERSION_NOT_FOUND', `Source version "${srcAssetId}:${srcVersionId}" not found`),
      );
    }
    sourceRef = {
      assetId: srcAssetId,
      versionId: srcVersionId,
      rootOriginalVersionId: srcVerRes.value.versionRelationships.rootOriginalVersionId,
      sourceRegion: layer.provenance.sourceRegion,
    };
  }

  const op =
    layer.provenance.derivationOperation === 'extract_region' ||
    layer.provenance.derivationOperation === 'occluded_reconstruction' ||
    layer.provenance.derivationOperation === 'layer_separation' ||
    layer.provenance.derivationOperation === 'pixel_edit'
      ? layer.provenance.derivationOperation
      : sourceRef
        ? 'layer_separation'
        : 'upload';

  const reconstructionEvidence = {
    layerStudioProjectId: project.projectId,
    layerId: layer.layerId,
    position: layer.position,
    reconstructionStatus: layer.reconstructionStatus,
    reconstructedRegions: layer.provenance.reconstructedRegions,
    intentionalCutouts: layer.provenance.intentionalCutouts,
    intentionalDetails: layer.provenance.intentionalDetails,
    directionalZOverrides: layer.directionalZOverrides,
  };

  let savedResult: StorageResult<{ asset: UniversalAsset; version: AssetVersion }>;

  const canAppendExisting =
    input.saveMode !== 'new_asset' &&
    Boolean(layer.provenance.persistedAssetId) &&
    Boolean(layer.provenance.persistedVersionId) &&
    layer.provenance.persistedAssetId !== project.sourceAssetId;

  if (canAppendExisting && layer.provenance.persistedAssetId && layer.provenance.persistedVersionId) {
    savedResult = await workflow.saveDerivedLayerVersion({
      assetId: layer.provenance.persistedAssetId,
      parentVersionId: layer.provenance.persistedVersionId,
      pngBytes,
      alphaProfile: layer.alphaProfile,
      layerId: layer.layerId,
      layerName: layer.name,
      logicalCategory,
      baseZOrder: layer.zOrder,
      directionalZOverrides: layer.directionalZOverrides,
      localOrigin: { x: -layer.position.x, y: -layer.position.y },
      derivationOperation: op === 'upload' ? 'pixel_edit' : op,
      sourceRef: sourceRef
        ? {
            assetId: sourceRef.assetId,
            versionId: sourceRef.versionId,
            sourceRegion: sourceRef.sourceRegion,
          }
        : null,
      reconstructionEvidence,
      notes: input.notes ?? layer.notes,
      setAsPreferred: true,
    });
  } else {
    const baseSlug = normalizeSlug(input.slug ?? `${layer.name}-${layer.layerId.slice(0, 8)}`) || `layer-${crypto.randomUUID().slice(0, 6)}`;
    let finalSlug = baseSlug;
    if (!input.slug) {
      const dupCheck = await deps.repository.getAssetBySlug(finalSlug);
      if (dupCheck.ok && dupCheck.value) {
        finalSlug = `${baseSlug}-${crypto.randomUUID().slice(0, 4)}`;
      }
    }

    savedResult = await workflow.saveLayerAsLibraryAsset({
      slug: finalSlug,
      assetKind,
      logicalCategory,
      pngBytes,
      alphaProfile: layer.alphaProfile,
      tags,
      notes: input.notes ?? layer.notes,
      layerId: layer.layerId,
      layerName: layer.name,
      baseZOrder: layer.zOrder,
      directionalZOverrides: layer.directionalZOverrides,
      localOrigin: { x: -layer.position.x, y: -layer.position.y },
      derivationOperation: op,
      sourceRef,
      reconstructionEvidence,
    });
  }

  if (!savedResult.ok) return savedResult;

  const savedAsset = savedResult.value.asset;
  let savedVersion = savedResult.value.version;

  // Record optional TechnicalValidation if Layer QA has already been run (never grants editorial approval)
  if (project.qaReport) {
    const hasFail = project.qaReport.overallStatus === 'FAIL';
    const tvRes = await workflow.recordTechnicalValidation(
      savedAsset.assetId,
      savedVersion.versionId,
      {
        status: hasFail ? 'FAILED' : 'PASSED',
        assetTechnicalReport: {
          advisory: project.qaReport.overallStatus !== 'PASS',
          findings: project.qaReport.findings,
          summary: `Layer Studio QA (${project.qaReport.overallStatus}) for layer "${layer.name}"`,
        },
        animationQAReport: null,
        validatorVersion: project.qaReport.validatorVersion,
        validatedAt: project.qaReport.checkedAt,
        evidence: reconstructionEvidence,
      },
    );
    if (tvRes.ok) {
      const refreshedVer = await deps.repository.getVersion(
        savedAsset.assetId,
        savedVersion.versionId,
      );
      if (refreshedVer.ok && refreshedVer.value) {
        savedVersion = refreshedVer.value;
      }
    }
  }

  // Persist descriptive metadata for Artwork Studio visibility
  const now = new Date().toISOString();
  writeDescriptiveMetadataInSettings(deps.repository, savedAsset.assetId, {
    displayName: input.displayName?.trim() || layer.name,
    description:
      input.description ??
      (layer.notes || `Derived layer "${layer.name}" from Layer Studio project "${project.title}".`),
    sourceAttribution:
      input.sourceAttribution ??
      (srcAssetId ? `Derived from Library asset ${srcAssetId} (${srcVersionId})` : 'Layer Studio'),
    customMetadata: {
      layerStudioProjectId: project.projectId,
      layerId: layer.layerId,
      derivationOperation: op,
      reconstructionStatus: layer.reconstructionStatus,
      canvasPosition: `${layer.position.x},${layer.position.y}`,
    },
    updatedAt: now,
  });

  const metaRes = await deps.blobStore.getBlobMetadata(savedVersion.versionRelationships.sourceBlobSha256);
  const actualRole = metaRes.ok ? metaRes.value?.role : 'DERIVED_LAYER';
  const persistedRole: 'ORIGINAL' | 'CANONICAL_ARTWORK' | 'DERIVED_LAYER' =
    actualRole === 'ORIGINAL'
      ? 'ORIGINAL'
      : actualRole === 'CANONICAL_ARTWORK'
        ? 'CANONICAL_ARTWORK'
        : 'DERIVED_LAYER';

  const updatedProject: LayerProjectRecord = {
    ...project,
    layers: project.layers.map((l) =>
      l.layerId === layer.layerId
        ? {
            ...l,
            provenance: {
              ...l.provenance,
              persistedAssetId: savedAsset.assetId,
              persistedVersionId: savedVersion.versionId,
              persistedBlobRole: persistedRole,
              sourceBlobSha256: savedVersion.versionRelationships.sourceBlobSha256,
            },
            updatedAt: now,
          }
        : l,
    ),
    updatedAt: now,
  };
  const persistedProj = persistLayerProjectInSettings(deps.repository, updatedProject);
  if (!persistedProj.ok) return persistedProj;

  return okResult({
    asset: savedAsset,
    version: savedVersion,
    project: persistedProj.value,
  });
}

export async function saveCompositeArtworkToLibrary(
  deps: LayerServerDeps,
  projectId: string,
  input: {
    slug: string;
    displayName?: string;
    assetKind?: AssetKind;
    logicalCategory?: string;
    directionKey?: string;
    tags?: string[];
    description?: string;
    notes?: string;
  },
): Promise<StorageResult<{ asset: UniversalAsset; version: AssetVersion }>> {
  const projRes = getLayerProjectFromSettings(deps.repository, projectId);
  if (!projRes.ok) return projRes;
  const project = projRes.value;

  const entries: Array<{ layer: StudioLayerRecord; buffer: PixelBuffer | null }> = [];
  const compositeSourceRefs: Array<{ assetId: string; versionId: string }> = [];
  const refSeen = new Set<string>();

  if (project.sourceAssetId && project.sourceVersionId) {
    const key = `${project.sourceAssetId}:${project.sourceVersionId}`;
    refSeen.add(key);
    compositeSourceRefs.push({
      assetId: project.sourceAssetId,
      versionId: project.sourceVersionId,
    });
  }

  for (const layer of project.layers) {
    let buffer: PixelBuffer | null = null;
    if (layer.workingBlobSha256) {
      const readRes = await deps.blobStore.getBlob(layer.workingBlobSha256);
      if (readRes.ok) {
        try {
          buffer = decodePngBytesNode(readRes.value.bytes);
        } catch {
          buffer = null;
        }
      }
    }
    entries.push({ layer, buffer });

    if (layer.provenance.persistedAssetId && layer.provenance.persistedVersionId) {
      const key = `${layer.provenance.persistedAssetId}:${layer.provenance.persistedVersionId}`;
      if (!refSeen.has(key)) {
        refSeen.add(key);
        compositeSourceRefs.push({
          assetId: layer.provenance.persistedAssetId,
          versionId: layer.provenance.persistedVersionId,
        });
      }
    }
  }

  const dirKey = input.directionKey ?? project.activeDirectionKey ?? 'NONE';
  const composed = composeLayerBuffers(
    project.canvasDimensions.width,
    project.canvasDimensions.height,
    entries,
    dirKey,
  );
  const pngBytes = encodePixelBufferToPngNode(composed);
  const sha256 = computeSha256Hex(pngBytes);
  const now = new Date().toISOString();
  const assetId = `asset-${crypto.randomUUID()}`;
  const versionId = `ver-${crypto.randomUUID()}`;
  const logicalCategory = input.logicalCategory ?? 'effects_and_misc';

  const asset: UniversalAsset = {
    assetId,
    slug: normalizeSlug(input.slug) || `composite-${crypto.randomUUID().slice(0, 6)}`,
    assetKind: input.assetKind ?? 'prop',
    logicalCategory,
    currentPreferredVersionId: versionId,
    tags: Array.from(new Set([...(input.tags ?? []), 'layer-composite'])),
    createdAt: now,
    updatedAt: now,
  };

  const version: AssetVersion = AssetVersionSchema.parse({
    assetId,
    versionId,
    semver: '0.1.0',
    alphaProfile: 'antialiased_rgba',
    versionRelationships: {
      versionClass: 'ORIGINAL',
      derivationOperation: 'upload',
      rootOriginalVersionId: versionId,
      parentVersionId: null,
      restoredFromVersionId: null,
      supersededByVersionId: null,
      compositeSourceRefs,
      sourceFileOriginalName: `${asset.slug}.png`,
      sourceBlobSha256: sha256,
      authorId: 'layer-studio-artist',
      createdAt: now,
      originalityAttestation: true,
      notes: input.notes ?? `Composite snapshot (${dirKey}) from Layer Studio project "${project.title}"`,
    },
    metrics: {
      originalSourceDimensions: project.canvasDimensions,
      logicalPixelGridDimensions: project.canvasDimensions,
      gridScaleOrTransform: {
        scaleX: 1,
        scaleY: 1,
        offsetX: 0,
        offsetY: 0,
        samplingMethod: 'exact_1_to_1',
        verifiedBy: 'layer-studio-artist',
      },
      normalizationStatus: 'VERIFIED_LOGICAL_GRID',
      worldScaleCalibration: { status: 'UNVERIFIED', pixelsPerWorldUnit: null },
      defaultPivot: {
        x: Math.floor(project.canvasDimensions.width / 2),
        y: project.canvasDimensions.height - 1,
      },
      collisionFootprint: null,
    },
    structure: {
      layers: [],
      directionScheme: project.declaredDirections.length > 1 ? 'custom' : 'none',
      directions: {},
      animationSet: null,
    },
    attachments: { providedSockets: [], targetSocketId: null, proportionProfiles: {} },
    records: {
      technicalValidation: {
        status: 'PENDING',
        assetTechnicalReport: null,
        animationQAReport: null,
        validatorVersion: 'layer-studio-1.0.0',
        validatedAt: null,
        evidence: {
          layerStudioProjectId: project.projectId,
          directionKey: dirKey,
          layerCount: project.layers.length,
        },
      },
      editorialApproval: {
        status: 'PENDING',
        versionId,
        reviewerId: null,
        decidedAt: null,
        policyVersion: null,
        decisionHistory: [],
      },
      runtimeCompatibility: {},
      assetExportVerifications: {},
    },
  });

  const workflow = new LibraryWorkflowService({
    repository: deps.repository,
    blobStore: deps.blobStore,
  });
  const created = await workflow.createAssetWithBlobs({
    asset,
    initialVersion: version,
    blobs: [
      {
        bytes: pngBytes,
        mimeType: 'image/png',
        role: 'CANONICAL_ARTWORK',
      },
    ],
  });
  if (!created.ok) return created;

  writeDescriptiveMetadataInSettings(deps.repository, created.value.asset.assetId, {
    displayName: input.displayName?.trim() || `${project.title} Composite`,
    description: input.description ?? `Composed multi-layer artwork (${project.layers.length} layers, direction ${dirKey}).`,
    sourceAttribution: project.sourceAssetId
      ? `Composed from ${project.sourceAssetId}`
      : 'Layer Studio Composite',
    customMetadata: {
      layerStudioProjectId: project.projectId,
      directionKey: dirKey,
    },
    updatedAt: now,
  });

  return okResult({ asset: created.value.asset, version: created.value.version });
}
