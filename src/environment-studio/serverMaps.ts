import crypto from 'node:crypto';
import { normalizeSlug } from '../artwork-studio/index.ts';
import { validateMapElevationConsistency } from '../spatial/index.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../storage/errors.ts';
import { buildSmallRiversideHomesteadBlueprint, type HomesteadSlotBindings } from './homesteadBlueprint.ts';
import { cellKey, createDefaultTerrainLayers } from './mapOps.ts';
import {
  ENV_MAP_PREFIX,
  type EnvironmentMapProject,
  EnvironmentMapProjectSchema,
  type MapCollisionRegion,
  type MapDependencyIntegrityReport,
  type MapElevationRegion,
  type MapGridConfig,
  MapGridConfigSchema,
  type MapRampTransition,
  type MapRevision,
  MapRevisionSchema,
  type MapSpawnPoint,
  type MissingProductionAssetSlot,
  type PlacedObjectInstance,
  type PlacedStructureInstance,
  type TerrainLayer,
  getEnvironmentMapSettingKey,
} from './mapTypes.ts';
import {
  type EnvironmentServerDeps,
  getEnvironmentObjectFromSettings,
  getModularStructureFromSettings,
  getTerrainSetFromSettings,
  verifyPinnedEnvironmentDefinition,
} from './serverEnvironment.ts';
import type {
  EnvironmentDefinitionPin,
  EnvironmentValidationIssue,
} from './types.ts';

export function listEnvironmentMapsFromSettings(
  repository: EnvironmentServerDeps['repository'],
): EnvironmentMapProject[] {
  const settings = repository.getAllSettings();
  const out: EnvironmentMapProject[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(ENV_MAP_PREFIX)) continue;
    const parsed = EnvironmentMapProjectSchema.safeParse(value);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

export function getEnvironmentMapFromSettings(
  repository: EnvironmentServerDeps['repository'],
  mapId: string,
): StorageResult<EnvironmentMapProject> {
  const settings = repository.getAllSettings();
  const raw = settings[getEnvironmentMapSettingKey(mapId)];
  if (!raw) {
    return errResult(
      new StorageError('ASSET_NOT_FOUND', `Environment map "${mapId}" not found`),
    );
  }
  const parsed = EnvironmentMapProjectSchema.safeParse(raw);
  if (!parsed.success) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        `Environment map "${mapId}" failed schema validation`,
      ),
    );
  }
  return okResult(parsed.data);
}

function resolveUniqueMapSlug(
  existing: EnvironmentMapProject[],
  requestedSlug: string,
  excludeMapId?: string,
): StorageResult<string> {
  const slug = normalizeSlug(requestedSlug);
  if (!slug) {
    return errResult(
      new StorageError('VALIDATION_CONTRACT_ERROR', 'A non-empty alphanumeric map slug is required'),
    );
  }
  const conflict = existing.find((m) => m.mapId !== excludeMapId && m.slug === slug);
  if (conflict) {
    return errResult(
      new StorageError('IMMUTABLE_VERSION_CONFLICT', `Map slug "${slug}" is already in use`),
    );
  }
  return okResult(slug);
}

/**
 * Computes exact immutable dependencyPins from all bound Stage A references inside a MapRevision.
 * Never silently substitutes currentRevisionId when a specific revisionId is pinned.
 */
export function computeMapRevisionDependencyPins(
  deps: EnvironmentServerDeps,
  revision: MapRevision,
): {
  pins: EnvironmentDefinitionPin[];
  resolutionErrors: EnvironmentValidationIssue[];
} {
  const resolutionErrors: EnvironmentValidationIssue[] = [];
  const pinMap = new Map<string, EnvironmentDefinitionPin>();

  const pinTerrainRev = (terrainSetId: string, revisionId: string, field: string) => {
    const k = `terrain_set:${terrainSetId}:${revisionId}`;
    if (pinMap.has(k)) return;
    const got = getTerrainSetFromSettings(deps.repository, terrainSetId);
    if (!got.ok) {
      resolutionErrors.push({
        severity: 'error',
        code: 'MISSING_TERRAIN_SET',
        field,
        message: got.error.message,
      });
      return;
    }
    const rev = got.value.revisions.find((r) => r.revisionId === revisionId);
    if (!rev) {
      resolutionErrors.push({
        severity: 'error',
        code: 'MISSING_TERRAIN_SET_REVISION',
        field,
        message: `Exact terrain set revision "${revisionId}" not found on "${terrainSetId}".`,
      });
      return;
    }
    pinMap.set(k, {
      definitionKind: 'terrain_set',
      definitionId: terrainSetId,
      revisionId: rev.revisionId,
      revisionNumber: rev.revisionNumber,
      referencedAssets: rev.referencedAssets,
    });
  };

  const pinObjectRev = (objectDefId: string, revisionId: string, field: string) => {
    const k = `environment_object:${objectDefId}:${revisionId}`;
    if (pinMap.has(k)) return;
    const got = getEnvironmentObjectFromSettings(deps.repository, objectDefId);
    if (!got.ok) {
      resolutionErrors.push({
        severity: 'error',
        code: 'MISSING_ENVIRONMENT_OBJECT',
        field,
        message: got.error.message,
      });
      return;
    }
    const rev = got.value.revisions.find((r) => r.revisionId === revisionId);
    if (!rev) {
      resolutionErrors.push({
        severity: 'error',
        code: 'MISSING_ENVIRONMENT_OBJECT_REVISION',
        field,
        message: `Exact object revision "${revisionId}" not found on "${objectDefId}".`,
      });
      return;
    }
    pinMap.set(k, {
      definitionKind: 'environment_object',
      definitionId: objectDefId,
      revisionId: rev.revisionId,
      revisionNumber: rev.revisionNumber,
      referencedAssets: rev.referencedAssets,
    });
  };

  const pinStructureRev = (structureDefId: string, revisionId: string, field: string) => {
    const k = `modular_structure:${structureDefId}:${revisionId}`;
    if (pinMap.has(k)) return;
    const got = getModularStructureFromSettings(deps.repository, structureDefId);
    if (!got.ok) {
      resolutionErrors.push({
        severity: 'error',
        code: 'MISSING_MODULAR_STRUCTURE',
        field,
        message: got.error.message,
      });
      return;
    }
    const rev = got.value.revisions.find((r) => r.revisionId === revisionId);
    if (!rev) {
      resolutionErrors.push({
        severity: 'error',
        code: 'MISSING_MODULAR_STRUCTURE_REVISION',
        field,
        message: `Exact modular structure revision "${revisionId}" not found on "${structureDefId}".`,
      });
      return;
    }
    pinMap.set(k, {
      definitionKind: 'modular_structure',
      definitionId: structureDefId,
      revisionId: rev.revisionId,
      revisionNumber: rev.revisionNumber,
      referencedAssets: rev.referencedAssets,
    });
  };

  for (const layer of revision.terrainLayers) {
    for (const cell of Object.values(layer.cells)) {
      if (cell.terrainSetId && cell.terrainSetRevisionId) {
        pinTerrainRev(
          cell.terrainSetId,
          cell.terrainSetRevisionId,
          `terrainLayers[${layer.layerId}].cells[${cell.col},${cell.row}]`,
        );
      } else if (cell.terrainSetId && !cell.terrainSetRevisionId) {
        resolutionErrors.push({
          severity: 'error',
          code: 'UNPINNED_TERRAIN_REVISION',
          field: `terrainLayers[${layer.layerId}].cells[${cell.col},${cell.row}]`,
          message: `Terrain cell (${cell.col},${cell.row}) references terrainSetId "${cell.terrainSetId}" without a pinned terrainSetRevisionId.`,
        });
      }
    }
  }

  for (let i = 0; i < revision.placedObjects.length; i += 1) {
    const obj = revision.placedObjects[i];
    if (obj.objectDefId && obj.objectRevisionId) {
      pinObjectRev(obj.objectDefId, obj.objectRevisionId, `placedObjects[${i}]`);
    } else if (obj.objectDefId && !obj.objectRevisionId) {
      resolutionErrors.push({
        severity: 'error',
        code: 'UNPINNED_OBJECT_REVISION',
        field: `placedObjects[${i}].objectRevisionId`,
        message: `Placed object "${obj.instanceId}" references objectDefId "${obj.objectDefId}" without a pinned objectRevisionId.`,
      });
    }
  }

  for (let i = 0; i < revision.placedStructures.length; i += 1) {
    const st = revision.placedStructures[i];
    if (st.structureDefId && st.structureRevisionId) {
      pinStructureRev(st.structureDefId, st.structureRevisionId, `placedStructures[${i}]`);
    } else if (st.structureDefId && !st.structureRevisionId) {
      resolutionErrors.push({
        severity: 'error',
        code: 'UNPINNED_STRUCTURE_REVISION',
        field: `placedStructures[${i}].structureRevisionId`,
        message: `Placed structure "${st.instanceId}" references structureDefId "${st.structureDefId}" without a pinned structureRevisionId.`,
      });
    }
  }

  return {
    pins: Array.from(pinMap.values()),
    resolutionErrors,
  };
}

/**
 * Verifies every pinned Stage A dependency, underlying Library asset version,
 * content-addressed SHA-256 blob, tile/cell bounds, and elevation/collision consistency.
 * Never falls back to currentRevisionId or modifies historical revisions.
 */
export async function verifyMapRevisionDependencies(
  deps: EnvironmentServerDeps,
  revision: MapRevision,
): Promise<MapDependencyIntegrityReport> {
  const dependencyErrors: EnvironmentValidationIssue[] = [];
  const consistencyWarnings: EnvironmentValidationIssue[] = [];

  // 1. Verify existing pins directly
  const verifiedPinKeys = new Set<string>();
  for (let i = 0; i < revision.dependencyPins.length; i += 1) {
    const pin = revision.dependencyPins[i];
    verifiedPinKeys.add(`${pin.definitionKind}:${pin.definitionId}:${pin.revisionId}`);
    const report = await verifyPinnedEnvironmentDefinition(deps, pin);
    for (const err of report.errors) {
      dependencyErrors.push({
        ...err,
        field: `dependencyPins[${i}].${err.field}`,
      });
    }
    for (const warn of report.warnings) {
      consistencyWarnings.push({
        ...warn,
        field: `dependencyPins[${i}].${warn.field}`,
      });
    }
  }

  // 2. Verify all cell/object/structure references resolve strictly and are pinned
  const { pins: computedPins, resolutionErrors } = computeMapRevisionDependencyPins(deps, revision);
  dependencyErrors.push(...resolutionErrors);

  for (const computedPin of computedPins) {
    const key = `${computedPin.definitionKind}:${computedPin.definitionId}:${computedPin.revisionId}`;
    if (!verifiedPinKeys.has(key)) {
      const report = await verifyPinnedEnvironmentDefinition(deps, computedPin);
      dependencyErrors.push(...report.errors);
      consistencyWarnings.push(...report.warnings);
    }
  }

  // 3. Verify tile grid bounds and exact tileId presence in pinned TerrainTileSetRevision
  const terrainCache = new Map<string, ReturnType<typeof getTerrainSetFromSettings>>();
  for (const layer of revision.terrainLayers) {
    for (const cell of Object.values(layer.cells)) {
      if (
        cell.col < 0 ||
        cell.row < 0 ||
        cell.col >= revision.gridConfig.columns ||
        cell.row >= revision.gridConfig.rows
      ) {
        dependencyErrors.push({
          severity: 'error',
          code: 'CELL_OUT_OF_GRID_BOUNDS',
          field: `terrainLayers[${layer.layerId}].cells[${cell.col},${cell.row}]`,
          message: `Cell (${cell.col},${cell.row}) is outside grid bounds (${revision.gridConfig.columns}x${revision.gridConfig.rows}).`,
        });
      }

      if (cell.terrainSetId && cell.terrainSetRevisionId) {
        let got = terrainCache.get(cell.terrainSetId);
        if (!got) {
          got = getTerrainSetFromSettings(deps.repository, cell.terrainSetId);
          terrainCache.set(cell.terrainSetId, got);
        }
        if (got.ok) {
          const rev = got.value.revisions.find((r) => r.revisionId === cell.terrainSetRevisionId);
          if (rev && !rev.tiles.some((t) => t.tileId === cell.tileId)) {
            dependencyErrors.push({
              severity: 'error',
              code: 'MISSING_TILE_IN_PINNED_SET',
              field: `terrainLayers[${layer.layerId}].cells[${cell.col},${cell.row}].tileId`,
              message: `Tile "${cell.tileId}" does not exist in pinned terrain set revision "${rev.revisionId}".`,
            });
          }
        }
      }
    }
  }

  // 4. Elevation regions and ramps consistency
  const elevIssues = validateMapElevationConsistency(
    revision.elevationData.regions,
    revision.elevationData.ramps,
  );
  for (const issue of elevIssues) {
    if (issue.severity === 'error') {
      dependencyErrors.push({ ...issue });
    } else {
      consistencyWarnings.push({ ...issue });
    }
  }

  // 5. Missing production assets report (explicit slots not yet bound to Stage A PNG definitions)
  const missingProductionAssets: MissingProductionAssetSlot[] = revision.missingAssetSlots.filter(
    (slot) => !slot.boundDefinitionId || !slot.boundRevisionId,
  );

  if (missingProductionAssets.length > 0) {
    consistencyWarnings.push({
      severity: 'warning',
      code: 'MISSING_PRODUCTION_ARTWORK_SLOTS',
      field: 'missingAssetSlots',
      message: `${missingProductionAssets.length} production artwork slot(s) remain unbound and render with modular placeholder silhouettes.`,
    });
  }

  return {
    valid: dependencyErrors.length === 0,
    healthy: dependencyErrors.length === 0 && missingProductionAssets.length === 0,
    dependencyErrors,
    consistencyWarnings,
    missingProductionAssets,
  };
}

export async function createEnvironmentMapProject(
  deps: EnvironmentServerDeps,
  input: {
    title: string;
    slug?: string;
    description?: string;
    tags?: string[];
    template?: 'empty' | 'small_riverside_homestead';
    gridConfig?: MapGridConfig;
    terrainLayers?: TerrainLayer[];
    placedObjects?: PlacedObjectInstance[];
    placedStructures?: PlacedStructureInstance[];
    collisionData?: MapRevision['collisionData'];
    elevationData?: {
      regions: MapElevationRegion[];
      ramps: MapRampTransition[];
    };
    spawnPoints?: MapSpawnPoint[];
    missingAssetSlots?: MissingProductionAssetSlot[];
    homesteadBindings?: HomesteadSlotBindings;
    authorId?: string;
    summary?: string;
    notes?: string;
  },
): Promise<
  StorageResult<{ mapProject: EnvironmentMapProject; integrity: MapDependencyIntegrityReport }>
> {
  const now = new Date().toISOString();
  const mapId = `map-${crypto.randomUUID()}`;
  const title = input.title.trim();
  const existing = listEnvironmentMapsFromSettings(deps.repository);
  const slugRes = resolveUniqueMapSlug(existing, input.slug?.trim() || title);
  if (!slugRes.ok) return slugRes;

  const authorId = input.authorId?.trim() || 'studio-local-user';
  const revisionId = `maprev-${crypto.randomUUID()}`;

  let initialRevision: MapRevision;
  if (input.template === 'small_riverside_homestead') {
    initialRevision = buildSmallRiversideHomesteadBlueprint({
      mapId,
      revisionId,
      authorId,
      nowIso: now,
      bindings: input.homesteadBindings,
    });
    if (input.summary?.trim()) {
      initialRevision.summary = input.summary.trim();
    }
    if (input.notes !== undefined) {
      initialRevision.notes = input.notes;
    }
  } else {
    const parsedGrid = MapGridConfigSchema.safeParse(input.gridConfig ?? {});
    if (!parsedGrid.success) {
      return errResult(
        new StorageError(
          'VALIDATION_CONTRACT_ERROR',
          parsedGrid.error.issues[0]?.message ?? 'Invalid map grid configuration',
        ),
      );
    }

    initialRevision = MapRevisionSchema.parse({
      mapId,
      revisionId,
      revisionNumber: 1,
      parentRevisionId: null,
      createdAt: now,
      authorId,
      operation: 'create',
      summary: input.summary?.trim() || `Created map "${title}" (rev 1).`,
      gridConfig: parsedGrid.data,
      terrainLayers: input.terrainLayers ?? createDefaultTerrainLayers(),
      placedObjects: input.placedObjects ?? [],
      placedStructures: input.placedStructures ?? [],
      collisionData: input.collisionData ?? { cellOverrides: [], regions: [] },
      elevationData: input.elevationData ?? { regions: [], ramps: [] },
      spawnPoints: input.spawnPoints ?? [],
      dependencyPins: [],
      missingAssetSlots: input.missingAssetSlots ?? [],
      notes: input.notes ?? '',
    });
  }

  const { pins, resolutionErrors } = computeMapRevisionDependencyPins(deps, initialRevision);
  if (resolutionErrors.length > 0) {
    return errResult(
      new StorageError('VALIDATION_CONTRACT_ERROR', resolutionErrors[0].message),
    );
  }
  initialRevision.dependencyPins = pins;

  const project = EnvironmentMapProjectSchema.parse({
    mapId,
    title,
    slug: slugRes.value,
    description: input.description ?? '',
    tags: input.tags ?? [],
    currentRevision: 1,
    currentRevisionId: revisionId,
    revisions: [initialRevision],
    provenance: {
      authorId,
      createdAt: now,
      derivedFromDefinitionId: null,
      derivedFromRevisionId: null,
    },
    createdAt: now,
    updatedAt: now,
  });

  const integrity = await verifyMapRevisionDependencies(deps, project.revisions[0]);
  if (!integrity.valid) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        integrity.dependencyErrors[0]?.message ?? 'Map failed dependency verification',
      ),
    );
  }

  deps.repository.setSetting(getEnvironmentMapSettingKey(project.mapId), project);
  return okResult({ mapProject: project, integrity });
}

export async function saveImmutableMapRevision(
  deps: EnvironmentServerDeps,
  mapId: string,
  input: {
    title?: string;
    slug?: string;
    description?: string;
    tags?: string[];
    parentRevisionId?: string | null;
    operation?: 'update' | 'branch_from_revision';
    summary: string;
    gridConfig?: MapGridConfig;
    terrainLayers?: TerrainLayer[];
    placedObjects?: PlacedObjectInstance[];
    placedStructures?: PlacedStructureInstance[];
    collisionData?: {
      cellOverrides: MapRevision['collisionData']['cellOverrides'];
      regions: MapCollisionRegion[];
    };
    elevationData?: {
      regions: MapElevationRegion[];
      ramps: MapRampTransition[];
    };
    spawnPoints?: MapSpawnPoint[];
    missingAssetSlots?: MissingProductionAssetSlot[];
    authorId?: string;
    notes?: string;
  },
): Promise<
  StorageResult<{
    mapProject: EnvironmentMapProject;
    revision: MapRevision;
    integrity: MapDependencyIntegrityReport;
  }>
> {
  const existingRes = getEnvironmentMapFromSettings(deps.repository, mapId);
  if (!existingRes.ok) return existingRes;
  const existing = existingRes.value;

  const allMaps = listEnvironmentMapsFromSettings(deps.repository);
  const slugRes = input.slug
    ? resolveUniqueMapSlug(allMaps, input.slug, mapId)
    : okResult(existing.slug);
  if (!slugRes.ok) return slugRes;

  const baseRev =
    (input.parentRevisionId
      ? existing.revisions.find((r) => r.revisionId === input.parentRevisionId)
      : undefined) ??
    existing.revisions.find((r) => r.revisionId === existing.currentRevisionId) ??
    existing.revisions[existing.revisions.length - 1];

  if (!baseRev) {
    return errResult(
      new StorageError('VERSION_NOT_FOUND', 'Base map revision not found'),
    );
  }

  const now = new Date().toISOString();
  const nextRevNumber =
    Math.max(...existing.revisions.map((r) => r.revisionNumber), existing.currentRevision) + 1;
  const nextRevId = `maprev-${crypto.randomUUID()}`;
  const authorId = input.authorId?.trim() || existing.provenance.authorId || 'studio-local-user';

  const nextRevisionDraft = MapRevisionSchema.parse({
    mapId,
    revisionId: nextRevId,
    revisionNumber: nextRevNumber,
    parentRevisionId: baseRev.revisionId,
    createdAt: now,
    authorId,
    operation: input.operation ?? 'update',
    summary: input.summary.trim(),
    gridConfig: input.gridConfig ?? baseRev.gridConfig,
    terrainLayers: input.terrainLayers ?? baseRev.terrainLayers,
    placedObjects: input.placedObjects ?? baseRev.placedObjects,
    placedStructures: input.placedStructures ?? baseRev.placedStructures,
    collisionData: input.collisionData ?? baseRev.collisionData,
    elevationData: input.elevationData ?? baseRev.elevationData,
    spawnPoints: input.spawnPoints ?? baseRev.spawnPoints,
    dependencyPins: [],
    missingAssetSlots: input.missingAssetSlots ?? baseRev.missingAssetSlots,
    notes: input.notes ?? baseRev.notes,
  });

  const { pins, resolutionErrors } = computeMapRevisionDependencyPins(deps, nextRevisionDraft);
  if (resolutionErrors.length > 0) {
    return errResult(
      new StorageError('VALIDATION_CONTRACT_ERROR', resolutionErrors[0].message),
    );
  }
  nextRevisionDraft.dependencyPins = pins;

  const candidate = EnvironmentMapProjectSchema.parse({
    ...existing,
    title: input.title !== undefined ? input.title.trim() || existing.title : existing.title,
    slug: slugRes.value,
    description: input.description ?? existing.description,
    tags: input.tags ?? existing.tags,
    currentRevision: nextRevNumber,
    currentRevisionId: nextRevId,
    revisions: [...existing.revisions, nextRevisionDraft],
    updatedAt: now,
  });

  const savedRev = candidate.revisions[candidate.revisions.length - 1];
  const integrity = await verifyMapRevisionDependencies(deps, savedRev);
  if (!integrity.valid) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        integrity.dependencyErrors[0]?.message ?? 'Map revision failed dependency verification',
      ),
    );
  }

  deps.repository.setSetting(getEnvironmentMapSettingKey(candidate.mapId), candidate);
  return okResult({ mapProject: candidate, revision: savedRev, integrity });
}

/**
 * Binds an unbound missingAssetSlotId inside a map to a verified Stage A definition revision,
 * producing a brand-new immutable MapRevision without mutating earlier revisions.
 */
export async function bindMapAssetSlot(
  deps: EnvironmentServerDeps,
  mapId: string,
  input: {
    slotId: string;
    definitionKind: 'terrain_set' | 'environment_object' | 'modular_structure';
    definitionId: string;
    revisionId?: string | null;
    tileIdMap?: Record<string, string>;
    authorId?: string;
    summary?: string;
  },
): Promise<
  StorageResult<{
    mapProject: EnvironmentMapProject;
    revision: MapRevision;
    integrity: MapDependencyIntegrityReport;
  }>
> {
  const existingRes = getEnvironmentMapFromSettings(deps.repository, mapId);
  if (!existingRes.ok) return existingRes;
  const existing = existingRes.value;
  const currentRev =
    existing.revisions.find((r) => r.revisionId === existing.currentRevisionId) ??
    existing.revisions[existing.revisions.length - 1];

  const slot = currentRev.missingAssetSlots.find((s) => s.slotId === input.slotId);
  if (!slot) {
    return errResult(
      new StorageError('ASSET_NOT_FOUND', `Asset slot "${input.slotId}" not found on map "${mapId}"`),
    );
  }
  if (slot.role !== input.definitionKind) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        `Slot "${input.slotId}" expects role "${slot.role}" but received "${input.definitionKind}".`,
      ),
    );
  }

  let resolvedRevId = '';
  let nextLayers = currentRev.terrainLayers;
  let nextObjects = currentRev.placedObjects;
  let nextStructures = currentRev.placedStructures;

  if (input.definitionKind === 'terrain_set') {
    const got = getTerrainSetFromSettings(deps.repository, input.definitionId);
    if (!got.ok) return got;
    const rev = input.revisionId
      ? got.value.revisions.find((r) => r.revisionId === input.revisionId)
      : got.value.revisions.find((r) => r.revisionId === got.value.currentRevisionId);
    if (!rev) {
      return errResult(
        new StorageError(
          'VERSION_NOT_FOUND',
          `Terrain set revision "${input.revisionId ?? 'current'}" not found`,
        ),
      );
    }
    resolvedRevId = rev.revisionId;
    nextLayers = currentRev.terrainLayers.map((layer) => {
      const updatedCells: TerrainLayer['cells'] = {};
      for (const [k, cell] of Object.entries(layer.cells)) {
        if (cell.missingAssetSlotId === input.slotId) {
          const mappedTileId =
            input.tileIdMap?.[cell.tileId] ??
            (rev.tiles.some((t) => t.tileId === cell.tileId)
              ? cell.tileId
              : (rev.tiles[0]?.tileId ?? cell.tileId));
          updatedCells[k] = {
            ...cell,
            terrainSetId: got.value.terrainSetId,
            terrainSetRevisionId: rev.revisionId,
            tileId: mappedTileId,
            missingAssetSlotId: null,
          };
        } else {
          updatedCells[k] = cell;
        }
      }
      return {
        ...layer,
        cells: updatedCells,
      };
    });
  } else if (input.definitionKind === 'environment_object') {
    const got = getEnvironmentObjectFromSettings(deps.repository, input.definitionId);
    if (!got.ok) return got;
    const rev = input.revisionId
      ? got.value.revisions.find((r) => r.revisionId === input.revisionId)
      : got.value.revisions.find((r) => r.revisionId === got.value.currentRevisionId);
    if (!rev) {
      return errResult(
        new StorageError(
          'VERSION_NOT_FOUND',
          `Object revision "${input.revisionId ?? 'current'}" not found`,
        ),
      );
    }
    resolvedRevId = rev.revisionId;
    nextObjects = currentRev.placedObjects.map((obj) =>
      obj.missingAssetSlotId === input.slotId
        ? {
            ...obj,
            objectDefId: got.value.objectDefId,
            objectRevisionId: rev.revisionId,
            missingAssetSlotId: null,
            blueprintFallback: null,
          }
        : obj,
    );
  } else {
    const got = getModularStructureFromSettings(deps.repository, input.definitionId);
    if (!got.ok) return got;
    const rev = input.revisionId
      ? got.value.revisions.find((r) => r.revisionId === input.revisionId)
      : got.value.revisions.find((r) => r.revisionId === got.value.currentRevisionId);
    if (!rev) {
      return errResult(
        new StorageError(
          'VERSION_NOT_FOUND',
          `Structure revision "${input.revisionId ?? 'current'}" not found`,
        ),
      );
    }
    resolvedRevId = rev.revisionId;
    nextStructures = currentRev.placedStructures.map((st) =>
      st.missingAssetSlotId === input.slotId
        ? {
            ...st,
            structureDefId: got.value.structureDefId,
            structureRevisionId: rev.revisionId,
            missingAssetSlotId: null,
            blueprintFallback: null,
          }
        : st,
    );
  }

  const nextSlots = currentRev.missingAssetSlots.map((s) =>
    s.slotId === input.slotId
      ? {
          ...s,
          boundDefinitionId: input.definitionId,
          boundRevisionId: resolvedRevId,
        }
      : s,
  );

  return saveImmutableMapRevision(deps, mapId, {
    parentRevisionId: currentRev.revisionId,
    operation: 'update',
    summary:
      input.summary?.trim() ||
      `Bound slot "${slot.title}" to ${input.definitionKind} "${input.definitionId}" (${resolvedRevId}).`,
    terrainLayers: nextLayers,
    placedObjects: nextObjects,
    placedStructures: nextStructures,
    missingAssetSlots: nextSlots,
    authorId: input.authorId,
  });
}

export { cellKey };
