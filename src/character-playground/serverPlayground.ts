import crypto from 'node:crypto';
import type { AnimationAssetRecord } from '../animation-studio/index.ts';
import { listAnimationsFromSettings } from '../animation-studio/serverAnimations.ts';
import { readDescriptiveMetadataFromSettings } from '../artwork-studio/serverCatalog.ts';
import type { AssetVersion, UniversalAsset } from '../contracts/index.ts';
import type { DirectionalSpriteSet } from '../directional-sprite/index.ts';
import { listDirectionalSpriteSetsFromSettings } from '../directional-sprite/serverDirectional.ts';
import type {
  EnvironmentMapProject,
  EnvironmentObjectRevision,
  MapDefinitionsLookup,
  MapRevision,
  ModularStructureRevision,
  TerrainTileSetRevision,
} from '../environment-studio/index.ts';
import { buildSmallRiversideHomesteadBlueprint } from '../environment-studio/index.ts';
import {
  listEnvironmentObjectsFromSettings,
  listModularStructuresFromSettings,
  listTerrainSetsFromSettings,
} from '../environment-studio/serverEnvironment.ts';
import {
  getEnvironmentMapFromSettings,
  listEnvironmentMapsFromSettings,
  verifyMapRevisionDependencies,
} from '../environment-studio/serverMaps.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../storage/errors.ts';
import type { LocalFsBlobStore } from '../storage/fs/LocalFsBlobStore.ts';
import type { SqliteLibraryRepository } from '../storage/sqlite/SqliteLibraryRepository.ts';
import {
  evaluateAssetCompatibilityForPlayground,
  inspectCharacterCapabilities,
} from './capability.ts';
import {
  type CharacterCapabilityReport,
  DEFAULT_PLAYGROUND_SESSION_ID,
  PLAYGROUND_SESSION_PREFIX,
  type PlaygroundCharacterPin,
  type PlaygroundEventKind,
  type PlaygroundMapPin,
  type PlaygroundSessionRecord,
  PlaygroundSessionRecordSchema,
  getPlaygroundSessionSettingKey,
} from './types.ts';

export interface PlaygroundServerDeps {
  repository: SqliteLibraryRepository;
  blobStore: LocalFsBlobStore;
}

export interface PlaygroundCatalogCharacterEntry {
  asset: UniversalAsset;
  displayName: string;
  description: string;
  compatible: boolean;
  incompatibilityReason: string | null;
  versions: AssetVersion[];
  linkedSpriteSets: DirectionalSpriteSet[];
  linkedAnimations: AnimationAssetRecord[];
  defaultVersionCapability: CharacterCapabilityReport | null;
}

export interface PlaygroundCatalogMapOption {
  source: PlaygroundMapPin['source'];
  mapId: string;
  title: string;
  slug: string;
  currentRevisionId: string;
  revisions: MapRevision[];
}

export interface PlaygroundDependencyCheckReport {
  valid: boolean;
  characterStatus: 'unselected' | 'ok' | 'missing_asset' | 'missing_version' | 'blob_mismatch' | 'missing_blob' | 'incompatible';
  characterMessage: string | null;
  mapStatus: 'ok' | 'missing_map' | 'missing_revision' | 'dependency_error';
  mapMessage: string | null;
  missingDependencies: string[];
}

export function createDefaultPlaygroundSession(
  sessionId = DEFAULT_PLAYGROUND_SESSION_ID,
): PlaygroundSessionRecord {
  const now = new Date().toISOString();
  const baseline = buildSmallRiversideHomesteadBlueprint({ nowIso: now });
  const spawn = baseline.spawnPoints[0] ?? {
    worldX: 304,
    worldY: 368,
    elevationTier: 0,
    facingDirection: 'S',
  };

  return PlaygroundSessionRecordSchema.parse({
    sessionId,
    title: 'Character Playground Session',
    characterPin: null,
    mapPin: {
      source: 'canonical_homestead_baseline',
      mapId: baseline.mapId,
      revisionId: baseline.revisionId,
      revisionNumber: baseline.revisionNumber,
      title: 'Small Riverside Homestead (Baseline)',
    },
    movement: {
      worldX: spawn.worldX,
      worldY: spawn.worldY,
      elevationTier: spawn.elevationTier,
      elevationPx: spawn.elevationTier * 16,
      speedPxPerSec: 120,
      testingEnabled: true,
      paused: false,
      facingDirectionId: spawn.facingDirection || 'S',
      isMoving: false,
    },
    collision: {
      collisionEnabled: true,
      groundAnchorX: 16,
      groundAnchorY: 44,
      spriteScale: 1,
      depthOffsetY: 0,
      footprint: {
        shape: 'rect',
        offsetX: -8,
        offsetY: -6,
        width: 16,
        height: 8,
      },
    },
    camera: {
      mode: 'follow',
      zoom: 1.5,
      freeCenterX: spawn.worldX,
      freeCenterY: spawn.worldY,
      smoothFollow: true,
      clampToMapBounds: true,
    },
    animationState: {
      selectedCategory: 'idle',
      isPlaying: false,
      speedScale: 1,
      manualFrameIndex: 0,
    },
    debug: {
      showDebugOverlay: true,
      showTileGrid: false,
      showCollisionBoxes: true,
      showElevationOverlay: false,
      showCharacterAnchorAndBounds: true,
    },
    eventLog: [
      {
        eventId: `pevt-${crypto.randomUUID().slice(0, 10)}`,
        timestamp: now,
        kind: 'session_initialized',
        message: 'Initialized independent Character Playground session on Small Riverside Homestead.',
      },
    ],
    createdAt: now,
    updatedAt: now,
  });
}

export function listPlaygroundSessionsFromSettings(
  repository: SqliteLibraryRepository,
): PlaygroundSessionRecord[] {
  const settings = repository.getAllSettings();
  const out: PlaygroundSessionRecord[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(PLAYGROUND_SESSION_PREFIX)) continue;
    const parsed = PlaygroundSessionRecordSchema.safeParse(value);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

export function getOrCreatePlaygroundSessionFromSettings(
  repository: SqliteLibraryRepository,
  sessionId = DEFAULT_PLAYGROUND_SESSION_ID,
): PlaygroundSessionRecord {
  const settings = repository.getAllSettings();
  const key = getPlaygroundSessionSettingKey(sessionId);
  const raw = settings[key];
  if (raw) {
    const parsed = PlaygroundSessionRecordSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }
  }
  const created = createDefaultPlaygroundSession(sessionId);
  repository.setSetting(key, created);
  return created;
}

export function appendPlaygroundLogEntry(
  entries: PlaygroundSessionRecord['eventLog'],
  kind: PlaygroundEventKind,
  message: string,
): PlaygroundSessionRecord['eventLog'] {
  const next = [
    {
      eventId: `pevt-${crypto.randomUUID().slice(0, 10)}`,
      timestamp: new Date().toISOString(),
      kind,
      message: message.slice(0, 500),
    },
    ...entries,
  ];
  return next.slice(0, 200);
}

export async function verifyPlaygroundSessionDependencies(
  deps: PlaygroundServerDeps,
  session: PlaygroundSessionRecord,
): Promise<PlaygroundDependencyCheckReport> {
  const missingDependencies: string[] = [];
  let characterStatus: PlaygroundDependencyCheckReport['characterStatus'] = 'unselected';
  let characterMessage: string | null = null;

  if (session.characterPin) {
    const pin: PlaygroundCharacterPin = session.characterPin;
    const assetRes = await deps.repository.getAssetById(pin.assetId);
    if (!assetRes.ok || !assetRes.value) {
      characterStatus = 'missing_asset';
      characterMessage = `Pinned character asset "${pin.assetId}" does not exist in Library.`;
      missingDependencies.push(characterMessage);
    } else {
      const compat = evaluateAssetCompatibilityForPlayground(assetRes.value.assetKind);
      if (!compat.compatible) {
        characterStatus = 'incompatible';
        characterMessage = compat.reason ?? `Asset "${pin.assetId}" is incompatible.`;
        missingDependencies.push(characterMessage);
      } else {
        const verRes = await deps.repository.getVersion(pin.assetId, pin.versionId);
        if (!verRes.ok || !verRes.value) {
          characterStatus = 'missing_version';
          characterMessage = `Pinned immutable version "${pin.versionId}" on asset "${pin.assetId}" was not found (never substituted silently).`;
          missingDependencies.push(characterMessage);
        } else if (verRes.value.versionRelationships.sourceBlobSha256 !== pin.sourceBlobSha256) {
          characterStatus = 'blob_mismatch';
          characterMessage = `Pinned version "${pin.versionId}" blob SHA-256 mismatch.`;
          missingDependencies.push(characterMessage);
        } else {
          const existsRes = await deps.blobStore.exists(pin.sourceBlobSha256);
          if (!existsRes.ok || !existsRes.value) {
            characterStatus = 'missing_blob';
            characterMessage = `Character PNG blob "${pin.sourceBlobSha256}" is missing from local storage.`;
            missingDependencies.push(characterMessage);
          } else {
            characterStatus = 'ok';
          }
        }
      }
    }
  }

  let mapStatus: PlaygroundDependencyCheckReport['mapStatus'] = 'ok';
  let mapMessage: string | null = null;

  if (session.mapPin.source === 'saved_map_revision') {
    const mapRes = getEnvironmentMapFromSettings(deps.repository, session.mapPin.mapId);
    if (!mapRes.ok) {
      mapStatus = 'missing_map';
      mapMessage = `Pinned environment map "${session.mapPin.mapId}" does not exist.`;
      missingDependencies.push(mapMessage);
    } else {
      const exactRev = mapRes.value.revisions.find(
        (r) => r.revisionId === session.mapPin.revisionId,
      );
      if (!exactRev) {
        mapStatus = 'missing_revision';
        mapMessage = `Pinned exact map revision "${session.mapPin.revisionId}" was not found on map "${mapRes.value.title}".`;
        missingDependencies.push(mapMessage);
      } else {
        const integrity = await verifyMapRevisionDependencies(deps, exactRev);
        if (!integrity.valid) {
          mapStatus = 'dependency_error';
          mapMessage =
            integrity.dependencyErrors[0]?.message ??
            'Pinned map revision has broken Stage A/Library dependencies.';
          missingDependencies.push(mapMessage);
        }
      }
    }
  }

  return {
    valid: missingDependencies.length === 0,
    characterStatus,
    characterMessage,
    mapStatus,
    mapMessage,
    missingDependencies,
  };
}

export async function savePlaygroundSessionInSettings(
  deps: PlaygroundServerDeps,
  sessionId: string,
  payload: PlaygroundSessionRecord,
): Promise<
  StorageResult<{
    session: PlaygroundSessionRecord;
    dependencyReport: PlaygroundDependencyCheckReport;
  }>
> {
  const parsed = PlaygroundSessionRecordSchema.safeParse({
    ...payload,
    sessionId,
    updatedAt: new Date().toISOString(),
  });
  if (!parsed.success) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid Character Playground session state',
      ),
    );
  }

  const dependencyReport = await verifyPlaygroundSessionDependencies(deps, parsed.data);
  if (!dependencyReport.valid) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        dependencyReport.missingDependencies[0] ??
          'Playground session references missing or incompatible Library dependencies',
      ),
    );
  }

  deps.repository.setSetting(getPlaygroundSessionSettingKey(sessionId), parsed.data);
  return okResult({ session: parsed.data, dependencyReport });
}

export function resetPlaygroundSessionInSettings(
  repository: SqliteLibraryRepository,
  sessionId = DEFAULT_PLAYGROUND_SESSION_ID,
): PlaygroundSessionRecord {
  const reset = createDefaultPlaygroundSession(sessionId);
  reset.eventLog = appendPlaygroundLogEntry(
    reset.eventLog,
    'session_reset',
    'Reset Character Playground session to default testing baseline.',
  );
  repository.setSetting(getPlaygroundSessionSettingKey(sessionId), reset);
  return reset;
}

export function buildEnvironmentDefinitionsLookup(
  repository: SqliteLibraryRepository,
): MapDefinitionsLookup {
  const terrainSets = listTerrainSetsFromSettings(repository);
  const objects = listEnvironmentObjectsFromSettings(repository);
  const structures = listModularStructuresFromSettings(repository);

  const terrainSetsByRevisionId: Record<string, TerrainTileSetRevision> = {};
  for (const tset of terrainSets) {
    for (const rev of tset.revisions) {
      terrainSetsByRevisionId[rev.revisionId] = rev;
    }
  }

  const objectsByRevisionId: Record<string, EnvironmentObjectRevision> = {};
  for (const obj of objects) {
    for (const rev of obj.revisions) {
      objectsByRevisionId[rev.revisionId] = rev;
    }
  }

  const structuresByRevisionId: Record<string, ModularStructureRevision> = {};
  for (const st of structures) {
    for (const rev of st.revisions) {
      structuresByRevisionId[rev.revisionId] = rev;
    }
  }

  return {
    terrainSetsByRevisionId,
    objectsByRevisionId,
    structuresByRevisionId,
  };
}

/**
 * Builds the read-only Character Playground catalog of Library assets, directional sets,
 * animations, and immutable map revisions. Never mutates or auto-imports assets.
 */
export async function buildPlaygroundCatalog(deps: PlaygroundServerDeps): Promise<
  StorageResult<{
    characters: PlaygroundCatalogCharacterEntry[];
    directionalSpriteSets: DirectionalSpriteSet[];
    animations: AnimationAssetRecord[];
    maps: PlaygroundCatalogMapOption[];
    definitionsLookup: MapDefinitionsLookup;
  }>
> {
  const assetsRes = await deps.repository.queryAssets({ limit: 1000 });
  if (!assetsRes.ok) return assetsRes;

  const settings = deps.repository.getAllSettings();
  const spriteSets = listDirectionalSpriteSetsFromSettings(deps.repository);
  const animations = listAnimationsFromSettings(deps.repository);
  const characters: PlaygroundCatalogCharacterEntry[] = [];

  for (const summary of assetsRes.value) {
    const assetRes = await deps.repository.getAssetById(summary.assetId);
    if (!assetRes.ok) return assetRes;
    const asset = assetRes.value;
    if (!asset) continue;

    const versRes = await deps.repository.listVersions(asset.assetId);
    if (!versRes.ok) return versRes;
    const versions = versRes.value;
    if (versions.length === 0) continue;

    const preferredVer =
      (asset.currentPreferredVersionId
        ? versions.find((v) => v.versionId === asset.currentPreferredVersionId)
        : undefined) ?? versions[versions.length - 1];

    const compat = evaluateAssetCompatibilityForPlayground(asset.assetKind);
    const descriptive = readDescriptiveMetadataFromSettings(
      settings,
      asset.assetId,
      asset.slug,
      asset.updatedAt,
    );

    const linkedSpriteSets = spriteSets.filter(
      (s) =>
        s.provenance.sourceAssetId === asset.assetId ||
        Object.values(s.directions).some((d) => d.artworkRef?.assetId === asset.assetId),
    );
    const linkedSpriteSetIds = new Set(linkedSpriteSets.map((s) => s.spriteSetId));
    const linkedAnimations = animations.filter(
      (anim) =>
        anim.provenance.sourceAssetId === asset.assetId ||
        anim.revisions.some(
          (r) =>
            (r.linkedSpriteSetId && linkedSpriteSetIds.has(r.linkedSpriteSetId)) ||
            Object.values(r.sequences).some((seq) =>
              seq.frames.some((f) => f.sourceRef.assetId === asset.assetId),
            ),
        ),
    );

    const defaultVersionCapability = preferredVer
      ? inspectCharacterCapabilities({
          asset,
          version: preferredVer,
          directionalSpriteSets: spriteSets,
          animations,
        })
      : null;

    characters.push({
      asset,
      displayName: descriptive.displayName,
      description: descriptive.description,
      compatible: compat.compatible,
      incompatibilityReason: compat.reason,
      versions,
      linkedSpriteSets,
      linkedAnimations,
      defaultVersionCapability,
    });
  }

  const savedMaps: EnvironmentMapProject[] = listEnvironmentMapsFromSettings(deps.repository);
  const mapOptions: PlaygroundCatalogMapOption[] = savedMaps.map((m) => ({
    source: 'saved_map_revision',
    mapId: m.mapId,
    title: m.title,
    slug: m.slug,
    currentRevisionId: m.currentRevisionId,
    revisions: m.revisions,
  }));

  // Always offer canonical read-only Small Riverside Homestead baseline if not explicitly shadowed
  const baselineRev = buildSmallRiversideHomesteadBlueprint();
  mapOptions.push({
    source: 'canonical_homestead_baseline',
    mapId: baselineRev.mapId,
    title: 'Small Riverside Homestead (Canonical Baseline)',
    slug: 'small-riverside-homestead-baseline',
    currentRevisionId: baselineRev.revisionId,
    revisions: [baselineRev],
  });

  const definitionsLookup = buildEnvironmentDefinitionsLookup(deps.repository);

  return okResult({
    characters,
    directionalSpriteSets: spriteSets,
    animations,
    maps: mapOptions,
    definitionsLookup,
  });
}
