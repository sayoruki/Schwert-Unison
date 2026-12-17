import {
  type MapCollisionMode,
  isPointInsideCollisionShape,
  isPointInsideRect,
  resolveElevationAtWorldPoint,
  scaleCollisionShape,
} from '../spatial/index.ts';
import type {
  CollisionCellOverride,
  MapCollisionRegion,
  MapDefinitionsLookup,
  MapElevationRegion,
  MapGridConfig,
  MapRampTransition,
  MapRevision,
  MapSpawnPoint,
  PlacedObjectInstance,
  PlacedStructureInstance,
  PlacedStructurePartOverride,
  TerrainCell,
  TerrainLayer,
  TerrainLayerKind,
  TerrainTransitionRole,
} from './mapTypes.ts';
import type { TerrainTileDefinition, TerrainTileSetRevision } from './types.ts';

export function cellKey(col: number, row: number): string {
  return `${col},${row}`;
}

export function parseCellKey(key: string): { col: number; row: number } | null {
  const parts = key.split(',');
  if (parts.length !== 2) return null;
  const col = Number.parseInt(parts[0], 10);
  const row = Number.parseInt(parts[1], 10);
  if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || row < 0) return null;
  return { col, row };
}

export function createDefaultTerrainLayers(): TerrainLayer[] {
  return [
    {
      layerId: 'layer_base_ground',
      name: 'Base Ground',
      kind: 'base_ground',
      visible: true,
      locked: false,
      renderBand: 'ground_base',
      zOrder: 0,
      cells: {},
    },
    {
      layerId: 'layer_water',
      name: 'Water / River',
      kind: 'water',
      visible: true,
      locked: false,
      renderBand: 'ground_base',
      zOrder: 1,
      cells: {},
    },
    {
      layerId: 'layer_terrain_transitions',
      name: 'Terrain Transitions',
      kind: 'terrain_transitions',
      visible: true,
      locked: false,
      renderBand: 'ground_overlay',
      zOrder: 2,
      cells: {},
    },
    {
      layerId: 'layer_path_overlay',
      name: 'Paths & Roads',
      kind: 'path_overlay',
      visible: true,
      locked: false,
      renderBand: 'ground_overlay',
      zOrder: 3,
      cells: {},
    },
    {
      layerId: 'layer_raised_ground',
      name: 'Raised Ground / Banks',
      kind: 'raised_ground',
      visible: true,
      locked: false,
      renderBand: 'ground_overlay',
      zOrder: 4,
      cells: {},
    },
    {
      layerId: 'layer_ground_details',
      name: 'Ground Details',
      kind: 'ground_details',
      visible: true,
      locked: false,
      renderBand: 'ground_overlay',
      zOrder: 5,
      cells: {},
    },
  ];
}

export function isCellInGrid(col: number, row: number, grid: MapGridConfig): boolean {
  return (
    Number.isInteger(col) &&
    Number.isInteger(row) &&
    col >= 0 &&
    row >= 0 &&
    col < grid.columns &&
    row < grid.rows
  );
}

/**
 * Deterministically picks a tile from a pinned TerrainTileSetRevision matching a transition role
 * and optional category, without fabricating or modifying any artwork frames.
 */
export function selectDeterministicTransitionTile(
  terrainSetRevision: TerrainTileSetRevision,
  role: TerrainTransitionRole,
  preferredCategory?: string,
): TerrainTileDefinition | null {
  const pool = preferredCategory
    ? terrainSetRevision.tiles.filter((t) => t.category === preferredCategory)
    : terrainSetRevision.tiles;
  const candidates = pool.length > 0 ? pool : terrainSetRevision.tiles;
  if (candidates.length === 0) return null;

  const exactId = candidates.find(
    (t) =>
      t.tileId === role ||
      t.tileId.endsWith(`_${role}`) ||
      t.notes.toLowerCase().includes(`role:${role}`),
  );
  if (exactId) return exactId;

  const roleToken = role.replaceAll('_', ' ');
  const labelMatch = candidates.find((t) => t.label.toLowerCase().includes(roleToken));
  if (labelMatch) return labelMatch;

  return candidates[0] ?? null;
}

export function paintTerrainCell(
  revision: MapRevision,
  input: {
    layerId: string;
    col: number;
    row: number;
    cell: Omit<TerrainCell, 'col' | 'row'>;
  },
): MapRevision {
  if (!isCellInGrid(input.col, input.row, revision.gridConfig)) {
    return revision;
  }
  const targetLayer = revision.terrainLayers.find((l) => l.layerId === input.layerId);
  if (!targetLayer || targetLayer.locked) {
    return revision;
  }

  const key = cellKey(input.col, input.row);
  const nextCell: TerrainCell = {
    col: input.col,
    row: input.row,
    ...input.cell,
  };

  return {
    ...revision,
    terrainLayers: revision.terrainLayers.map((layer) =>
      layer.layerId === input.layerId
        ? {
            ...layer,
            cells: {
              ...layer.cells,
              [key]: nextCell,
            },
          }
        : layer,
    ),
  };
}

export function eraseTerrainCell(
  revision: MapRevision,
  layerId: string,
  col: number,
  row: number,
): MapRevision {
  const targetLayer = revision.terrainLayers.find((l) => l.layerId === layerId);
  if (!targetLayer || targetLayer.locked) return revision;
  const key = cellKey(col, row);
  if (!(key in targetLayer.cells)) return revision;

  const nextCells = { ...targetLayer.cells };
  delete nextCells[key];

  return {
    ...revision,
    terrainLayers: revision.terrainLayers.map((layer) =>
      layer.layerId === layerId ? { ...layer, cells: nextCells } : layer,
    ),
  };
}

export function paintTerrainRect(
  revision: MapRevision,
  input: {
    layerId: string;
    startCol: number;
    startRow: number;
    endCol: number;
    endRow: number;
    cell: Omit<TerrainCell, 'col' | 'row'>;
  },
): MapRevision {
  const targetLayer = revision.terrainLayers.find((l) => l.layerId === input.layerId);
  if (!targetLayer || targetLayer.locked) return revision;

  const minCol = Math.max(0, Math.min(input.startCol, input.endCol));
  const maxCol = Math.min(revision.gridConfig.columns - 1, Math.max(input.startCol, input.endCol));
  const minRow = Math.max(0, Math.min(input.startRow, input.endRow));
  const maxRow = Math.min(revision.gridConfig.rows - 1, Math.max(input.startRow, input.endRow));
  if (minCol > maxCol || minRow > maxRow) return revision;

  const nextCells = { ...targetLayer.cells };
  for (let row = minRow; row <= maxRow; row += 1) {
    for (let col = minCol; col <= maxCol; col += 1) {
      nextCells[cellKey(col, row)] = {
        col,
        row,
        ...input.cell,
      };
    }
  }

  return {
    ...revision,
    terrainLayers: revision.terrainLayers.map((layer) =>
      layer.layerId === input.layerId ? { ...layer, cells: nextCells } : layer,
    ),
  };
}

export function toggleTerrainLayerVisibility(revision: MapRevision, layerId: string): MapRevision {
  return {
    ...revision,
    terrainLayers: revision.terrainLayers.map((l) =>
      l.layerId === layerId ? { ...l, visible: !l.visible } : l,
    ),
  };
}

export function toggleTerrainLayerLock(revision: MapRevision, layerId: string): MapRevision {
  return {
    ...revision,
    terrainLayers: revision.terrainLayers.map((l) =>
      l.layerId === layerId ? { ...l, locked: !l.locked } : l,
    ),
  };
}

export function snapWorldCoordToGrid(
  value: number,
  step: number,
  enabled: boolean,
): number {
  if (!enabled || step <= 0) return Math.round(value);
  return Math.round(value / step) * step;
}

export function placeObjectInstance(
  revision: MapRevision,
  instance: PlacedObjectInstance,
): MapRevision {
  const snappedX = instance.snapToGrid
    ? snapWorldCoordToGrid(instance.worldX, revision.gridConfig.tileWidth, true)
    : instance.worldX;
  const snappedY = instance.snapToGrid
    ? snapWorldCoordToGrid(instance.worldY, revision.gridConfig.tileHeight, true)
    : instance.worldY;
  const next: PlacedObjectInstance = {
    ...instance,
    worldX: snappedX,
    worldY: snappedY,
  };
  return {
    ...revision,
    placedObjects: [...revision.placedObjects, next],
  };
}

export function moveObjectInstance(
  revision: MapRevision,
  instanceId: string,
  worldX: number,
  worldY: number,
): MapRevision {
  return {
    ...revision,
    placedObjects: revision.placedObjects.map((obj) => {
      if (obj.instanceId !== instanceId) return obj;
      return {
        ...obj,
        worldX: obj.snapToGrid
          ? snapWorldCoordToGrid(worldX, revision.gridConfig.tileWidth, true)
          : worldX,
        worldY: obj.snapToGrid
          ? snapWorldCoordToGrid(worldY, revision.gridConfig.tileHeight, true)
          : worldY,
      };
    }),
  };
}

export function updateObjectInstance(
  revision: MapRevision,
  instanceId: string,
  patch: Partial<Omit<PlacedObjectInstance, 'instanceId'>>,
): MapRevision {
  return {
    ...revision,
    placedObjects: revision.placedObjects.map((obj) =>
      obj.instanceId === instanceId ? { ...obj, ...patch } : obj,
    ),
  };
}

export function duplicateObjectInstance(
  revision: MapRevision,
  instanceId: string,
  newInstanceId: string,
  offsetPx = { dx: 16, dy: 16 },
): MapRevision {
  const source = revision.placedObjects.find((o) => o.instanceId === instanceId);
  if (!source) return revision;
  const copy: PlacedObjectInstance = {
    ...source,
    instanceId: newInstanceId,
    label: `${source.label} (Copy)`,
    worldX: source.worldX + offsetPx.dx,
    worldY: source.worldY + offsetPx.dy,
  };
  return {
    ...revision,
    placedObjects: [...revision.placedObjects, copy],
  };
}

export function deleteObjectInstance(revision: MapRevision, instanceId: string): MapRevision {
  return {
    ...revision,
    placedObjects: revision.placedObjects.filter((o) => o.instanceId !== instanceId),
  };
}

export function placeStructureInstance(
  revision: MapRevision,
  instance: PlacedStructureInstance,
): MapRevision {
  const snappedX = instance.snapToGrid
    ? snapWorldCoordToGrid(instance.worldX, revision.gridConfig.tileWidth, true)
    : instance.worldX;
  const snappedY = instance.snapToGrid
    ? snapWorldCoordToGrid(instance.worldY, revision.gridConfig.tileHeight, true)
    : instance.worldY;
  return {
    ...revision,
    placedStructures: [
      ...revision.placedStructures,
      {
        ...instance,
        worldX: snappedX,
        worldY: snappedY,
      },
    ],
  };
}

export function moveStructureInstance(
  revision: MapRevision,
  instanceId: string,
  worldX: number,
  worldY: number,
): MapRevision {
  return {
    ...revision,
    placedStructures: revision.placedStructures.map((st) => {
      if (st.instanceId !== instanceId) return st;
      return {
        ...st,
        worldX: st.snapToGrid
          ? snapWorldCoordToGrid(worldX, revision.gridConfig.tileWidth, true)
          : worldX,
        worldY: st.snapToGrid
          ? snapWorldCoordToGrid(worldY, revision.gridConfig.tileHeight, true)
          : worldY,
      };
    }),
  };
}

export function updateStructureInstance(
  revision: MapRevision,
  instanceId: string,
  patch: Partial<Omit<PlacedStructureInstance, 'instanceId'>>,
): MapRevision {
  return {
    ...revision,
    placedStructures: revision.placedStructures.map((st) =>
      st.instanceId === instanceId ? { ...st, ...patch } : st,
    ),
  };
}

export function updateStructurePartOverride(
  revision: MapRevision,
  instanceId: string,
  override: PlacedStructurePartOverride,
): MapRevision {
  return {
    ...revision,
    placedStructures: revision.placedStructures.map((st) => {
      if (st.instanceId !== instanceId) return st;
      const others = st.partOverrides.filter((p) => p.partId !== override.partId);
      return {
        ...st,
        partOverrides: [...others, override],
      };
    }),
  };
}

export function duplicateStructureInstance(
  revision: MapRevision,
  instanceId: string,
  newInstanceId: string,
  offsetPx = { dx: 32, dy: 32 },
): MapRevision {
  const source = revision.placedStructures.find((s) => s.instanceId === instanceId);
  if (!source) return revision;
  const copy: PlacedStructureInstance = {
    ...source,
    instanceId: newInstanceId,
    label: `${source.label} (Copy)`,
    worldX: source.worldX + offsetPx.dx,
    worldY: source.worldY + offsetPx.dy,
    partOverrides: source.partOverrides.map((p) => ({ ...p })),
  };
  return {
    ...revision,
    placedStructures: [...revision.placedStructures, copy],
  };
}

export function deleteStructureInstance(revision: MapRevision, instanceId: string): MapRevision {
  return {
    ...revision,
    placedStructures: revision.placedStructures.filter((s) => s.instanceId !== instanceId),
  };
}

export function setCollisionCellOverride(
  revision: MapRevision,
  override: CollisionCellOverride,
): MapRevision {
  if (!isCellInGrid(override.col, override.row, revision.gridConfig)) return revision;
  const filtered = revision.collisionData.cellOverrides.filter(
    (c) => !(c.col === override.col && c.row === override.row),
  );
  return {
    ...revision,
    collisionData: {
      ...revision.collisionData,
      cellOverrides: [...filtered, override],
    },
  };
}

export function clearCollisionCellOverride(
  revision: MapRevision,
  col: number,
  row: number,
): MapRevision {
  return {
    ...revision,
    collisionData: {
      ...revision.collisionData,
      cellOverrides: revision.collisionData.cellOverrides.filter(
        (c) => !(c.col === col && c.row === row),
      ),
    },
  };
}

export function addCollisionRegion(revision: MapRevision, region: MapCollisionRegion): MapRevision {
  return {
    ...revision,
    collisionData: {
      ...revision.collisionData,
      regions: [...revision.collisionData.regions.filter((r) => r.regionId !== region.regionId), region],
    },
  };
}

export function removeCollisionRegion(revision: MapRevision, regionId: string): MapRevision {
  return {
    ...revision,
    collisionData: {
      ...revision.collisionData,
      regions: revision.collisionData.regions.filter((r) => r.regionId !== regionId),
    },
  };
}

export function addElevationRegion(revision: MapRevision, region: MapElevationRegion): MapRevision {
  return {
    ...revision,
    elevationData: {
      ...revision.elevationData,
      regions: [...revision.elevationData.regions.filter((r) => r.regionId !== region.regionId), region],
    },
  };
}

export function removeElevationRegion(revision: MapRevision, regionId: string): MapRevision {
  return {
    ...revision,
    elevationData: {
      ...revision.elevationData,
      regions: revision.elevationData.regions.filter((r) => r.regionId !== regionId),
    },
  };
}

export function addRampTransition(revision: MapRevision, ramp: MapRampTransition): MapRevision {
  return {
    ...revision,
    elevationData: {
      ...revision.elevationData,
      ramps: [...revision.elevationData.ramps.filter((r) => r.rampId !== ramp.rampId), ramp],
    },
  };
}

export function removeRampTransition(revision: MapRevision, rampId: string): MapRevision {
  return {
    ...revision,
    elevationData: {
      ...revision.elevationData,
      ramps: revision.elevationData.ramps.filter((r) => r.rampId !== rampId),
    },
  };
}

export function upsertSpawnPoint(revision: MapRevision, spawn: MapSpawnPoint): MapRevision {
  return {
    ...revision,
    spawnPoints: [
      ...revision.spawnPoints.filter((s) => s.spawnId !== spawn.spawnId),
      spawn,
    ],
  };
}

export function removeSpawnPoint(revision: MapRevision, spawnId: string): MapRevision {
  return {
    ...revision,
    spawnPoints: revision.spawnPoints.filter((s) => s.spawnId !== spawnId),
  };
}

// =========================================================================
// Deterministic Undo / Redo History
// =========================================================================

export interface MapUndoHistory {
  past: MapRevision[];
  present: MapRevision;
  future: MapRevision[];
  maxDepth: number;
}

export function createMapUndoHistory(initial: MapRevision, maxDepth = 50): MapUndoHistory {
  return {
    past: [],
    present: initial,
    future: [],
    maxDepth,
  };
}

export function commitDraftToUndoHistory(
  history: MapUndoHistory,
  nextDraft: MapRevision,
): MapUndoHistory {
  if (nextDraft === history.present) return history;
  const nextPast = [...history.past, history.present];
  if (nextPast.length > history.maxDepth) {
    nextPast.shift();
  }
  return {
    ...history,
    past: nextPast,
    present: nextDraft,
    future: [],
  };
}

export function undoMapHistory(history: MapUndoHistory): MapUndoHistory {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    ...history,
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redoMapHistory(history: MapUndoHistory): MapUndoHistory {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    ...history,
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
  };
}

// =========================================================================
// Walkability, Collision, & Elevation Evaluation
// =========================================================================

export interface WorldPointEvaluation {
  walkable: boolean;
  mode: MapCollisionMode;
  elevationTier: number;
  elevationPx: number;
  source: string;
}

function getTerrainLayerByKind(revision: MapRevision, kind: TerrainLayerKind): TerrainLayer[] {
  return revision.terrainLayers.filter((l) => l.kind === kind);
}

export function evaluateWorldPointCollisionAndElevation(
  revision: MapRevision,
  worldX: number,
  worldY: number,
  lookup: MapDefinitionsLookup,
  options?: { actorElevationTier?: number },
): WorldPointEvaluation {
  const { tileWidth, tileHeight, columns, rows } = revision.gridConfig;
  const col = Math.floor(worldX / tileWidth);
  const row = Math.floor(worldY / tileHeight);

  const elev = resolveElevationAtWorldPoint(
    worldX,
    worldY,
    revision.elevationData.regions,
    revision.elevationData.ramps,
    0,
  );
  const activeTier = options?.actorElevationTier ?? elev.elevationTier;

  if (col < 0 || row < 0 || col >= columns || row >= rows) {
    return {
      walkable: false,
      mode: 'blocked',
      elevationTier: activeTier,
      elevationPx: elev.elevationPx,
      source: 'map_bounds',
    };
  }

  // 1. Check explicit collision regions (blocked / walkable / bridge_deck_walkable)
  for (const reg of revision.collisionData.regions) {
    if (isPointInsideCollisionShape(worldX, worldY, reg.originX, reg.originY, reg.shape)) {
      if (reg.mode === 'blocked') {
        return {
          walkable: false,
          mode: 'blocked',
          elevationTier: reg.elevationTier,
          elevationPx: elev.elevationPx,
          source: `collision_region:${reg.regionId}`,
        };
      }
    }
  }

  // 2. Check modular structures (solid walls/railings block; bridge decks can supply bridge_deck_walkable)
  let onWalkableBridgeDeck = false;
  let bridgeDeckTier = activeTier;

  for (const st of revision.placedStructures) {
    if (!st.visible) continue;
    const defRev = st.structureRevisionId
      ? lookup.structuresByRevisionId[st.structureRevisionId]
      : undefined;

    const parts = defRev
      ? defRev.parts.map((p) => {
          const override = st.partOverrides.find((o) => o.partId === p.partId);
          const reg = p.sourceAsset.sourceRegion ?? p.sourceAsset.naturalDimensions;
          return {
            partId: p.partId,
            role: p.role,
            visible: override?.visible ?? p.visibleByDefault,
            localX: p.localX,
            localY: p.localY,
            width: reg.width,
            height: reg.height,
            elevationTier: st.elevationTier + (override?.elevationTierOffsetOverride ?? p.elevationTierOffset),
            collisionOverride:
              override?.collisionOverride !== undefined
                ? override.collisionOverride
                : p.collisionOverride,
            walkableDeck: p.role === 'deck' && defRev.elevation.walkableSurfaceElevationPx !== null,
          };
        })
      : (st.blueprintFallback?.parts ?? []).map((p) => {
          const override = st.partOverrides.find((o) => o.partId === p.partId);
          return {
            partId: p.partId,
            role: p.role,
            visible: override?.visible ?? p.visibleByDefault,
            localX: p.localX,
            localY: p.localY,
            width: p.width,
            height: p.height,
            elevationTier: st.elevationTier + (override?.elevationTierOffsetOverride ?? p.elevationTierOffset),
            collisionOverride:
              override?.collisionOverride !== undefined
                ? override.collisionOverride
                : p.collisionOverride,
            walkableDeck: p.walkableDeck,
          };
        });

    for (const part of parts) {
      if (!part.visible) continue;
      const partOriginX = st.worldX + part.localX * st.scale;
      const partOriginY = st.worldY + part.localY * st.scale;

      if (part.collisionOverride && part.collisionOverride.shape !== 'none') {
        const scaledShape = scaleCollisionShape(part.collisionOverride, st.scale);
        if (isPointInsideCollisionShape(worldX, worldY, partOriginX, partOriginY, scaledShape)) {
          return {
            walkable: false,
            mode: 'blocked',
            elevationTier: part.elevationTier,
            elevationPx: elev.elevationPx,
            source: `structure_part:${st.instanceId}:${part.partId}`,
          };
        }
      }

      if (
        part.walkableDeck &&
        isPointInsideRect(worldX, worldY, {
          x: partOriginX,
          y: partOriginY,
          width: part.width * st.scale,
          height: part.height * st.scale,
        })
      ) {
        onWalkableBridgeDeck = true;
        bridgeDeckTier = part.elevationTier;
      }
    }
  }

  // 3. Check placed objects (e.g., tree trunk blocks, flower collision=none stays walkable)
  for (const obj of revision.placedObjects) {
    if (!obj.visible) continue;
    const defRev = obj.objectRevisionId ? lookup.objectsByRevisionId[obj.objectRevisionId] : undefined;
    const shape = defRev ? defRev.collisionShape : obj.blueprintFallback?.collisionShape;
    if (!shape || shape.shape === 'none') continue;
    const scaled = scaleCollisionShape(shape, obj.scale);
    if (isPointInsideCollisionShape(worldX, worldY, obj.worldX, obj.worldY, scaled)) {
      return {
        walkable: false,
        mode: 'blocked',
        elevationTier: obj.elevationTier,
        elevationPx: elev.elevationPx,
        source: `object:${obj.instanceId}`,
      };
    }
  }

  // 4. Check explicit cell collision overrides (including bridge_deck_walkable over water)
  const cellOverride = revision.collisionData.cellOverrides.find(
    (c) => c.col === col && c.row === row,
  );
  if (cellOverride) {
    if (cellOverride.mode === 'bridge_deck_walkable' || cellOverride.mode === 'walkable') {
      return {
        walkable: true,
        mode: cellOverride.mode,
        elevationTier: cellOverride.elevationTier,
        elevationPx: cellOverride.elevationTier * 16,
        source: `cell_override:${col},${row}`,
      };
    }
    return {
      walkable: false,
      mode: cellOverride.mode,
      elevationTier: cellOverride.elevationTier,
      elevationPx: elev.elevationPx,
      source: `cell_override:${col},${row}`,
    };
  }

  // 5. Bridge deck part walkable override beats water beneath it!
  if (onWalkableBridgeDeck) {
    return {
      walkable: true,
      mode: 'bridge_deck_walkable',
      elevationTier: bridgeDeckTier,
      elevationPx: bridgeDeckTier * 16,
      source: 'bridge_deck_part',
    };
  }

  const key = cellKey(col, row);

  // 6. Check water layer
  for (const waterLayer of getTerrainLayerByKind(revision, 'water')) {
    const waterCell = waterLayer.cells[key];
    if (!waterCell) continue;
    if (waterCell.walkableOverride === 'bridge_deck_walkable' || waterCell.walkableOverride === 'walkable') {
      return {
        walkable: true,
        mode: waterCell.walkableOverride,
        elevationTier: activeTier,
        elevationPx: elev.elevationPx,
        source: `terrain_cell:${waterLayer.layerId}:${key}`,
      };
    }
    return {
      walkable: false,
      mode: 'water',
      elevationTier: activeTier,
      elevationPx: elev.elevationPx,
      source: `terrain_cell:${waterLayer.layerId}:${key}`,
    };
  }

  // 7. Check base/raised terrain tile walkability from pinned TerrainTileSetRevision
  const layersTopDown = [...revision.terrainLayers].sort((a, b) => b.zOrder - a.zOrder);
  for (const layer of layersTopDown) {
    const cell = layer.cells[key];
    if (!cell) continue;
    if (cell.walkableOverride !== 'inherit') {
      return {
        walkable: cell.walkableOverride === 'walkable' || cell.walkableOverride === 'bridge_deck_walkable',
        mode: cell.walkableOverride,
        elevationTier: activeTier + cell.elevationTierOffset,
        elevationPx: elev.elevationPx,
        source: `terrain_cell:${layer.layerId}:${key}`,
      };
    }
    if (cell.terrainSetRevisionId) {
      const tset = lookup.terrainSetsByRevisionId[cell.terrainSetRevisionId];
      const tile = tset?.tiles.find((t) => t.tileId === cell.tileId);
      if (tile) {
        const mode: MapCollisionMode =
          tile.surfaceClassification === 'water'
            ? 'water'
            : tile.surfaceClassification === 'bridge_deck'
              ? 'bridge_deck_walkable'
              : tile.walkable
                ? 'walkable'
                : 'blocked';
        return {
          walkable: tile.walkable,
          mode,
          elevationTier: activeTier + cell.elevationTierOffset,
          elevationPx: elev.elevationPx,
          source: `terrain_tile:${cell.tileId}`,
        };
      }
    }
  }

  return {
    walkable: true,
    mode: 'walkable',
    elevationTier: activeTier,
    elevationPx: elev.elevationPx,
    source: 'default_ground',
  };
}

// =========================================================================
// Map Revision Comparison Summary
// =========================================================================

export interface MapRevisionComparison {
  fromRevisionNumber: number;
  toRevisionNumber: number;
  changedTerrainCells: number;
  addedObjects: string[];
  removedObjects: string[];
  movedObjects: string[];
  addedStructures: string[];
  removedStructures: string[];
  movedStructures: string[];
  changedCollisionOverrides: number;
  changedElevationRegions: number;
  changedDependencyPins: boolean;
}

export function compareMapRevisions(fromRev: MapRevision, toRev: MapRevision): MapRevisionComparison {
  let changedTerrainCells = 0;
  const allLayerIds = new Set([
    ...fromRev.terrainLayers.map((l) => l.layerId),
    ...toRev.terrainLayers.map((l) => l.layerId),
  ]);
  for (const layerId of allLayerIds) {
    const a = fromRev.terrainLayers.find((l) => l.layerId === layerId)?.cells ?? {};
    const b = toRev.terrainLayers.find((l) => l.layerId === layerId)?.cells ?? {};
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) {
        changedTerrainCells += 1;
      }
    }
  }

  const fromObjMap = new Map(fromRev.placedObjects.map((o) => [o.instanceId, o]));
  const toObjMap = new Map(toRev.placedObjects.map((o) => [o.instanceId, o]));
  const addedObjects = toRev.placedObjects
    .filter((o) => !fromObjMap.has(o.instanceId))
    .map((o) => o.instanceId);
  const removedObjects = fromRev.placedObjects
    .filter((o) => !toObjMap.has(o.instanceId))
    .map((o) => o.instanceId);
  const movedObjects = toRev.placedObjects
    .filter((o) => {
      const prev = fromObjMap.get(o.instanceId);
      return prev && (prev.worldX !== o.worldX || prev.worldY !== o.worldY);
    })
    .map((o) => o.instanceId);

  const fromStrMap = new Map(fromRev.placedStructures.map((s) => [s.instanceId, s]));
  const toStrMap = new Map(toRev.placedStructures.map((s) => [s.instanceId, s]));
  const addedStructures = toRev.placedStructures
    .filter((s) => !fromStrMap.has(s.instanceId))
    .map((s) => s.instanceId);
  const removedStructures = fromRev.placedStructures
    .filter((s) => !toStrMap.has(s.instanceId))
    .map((s) => s.instanceId);
  const movedStructures = toRev.placedStructures
    .filter((s) => {
      const prev = fromStrMap.get(s.instanceId);
      return prev && (prev.worldX !== s.worldX || prev.worldY !== s.worldY);
    })
    .map((s) => s.instanceId);

  const changedCollisionOverrides =
    Math.abs(fromRev.collisionData.cellOverrides.length - toRev.collisionData.cellOverrides.length) +
    (JSON.stringify(fromRev.collisionData) === JSON.stringify(toRev.collisionData) ? 0 : 1);

  const changedElevationRegions =
    Math.abs(fromRev.elevationData.regions.length - toRev.elevationData.regions.length) +
    Math.abs(fromRev.elevationData.ramps.length - toRev.elevationData.ramps.length);

  return {
    fromRevisionNumber: fromRev.revisionNumber,
    toRevisionNumber: toRev.revisionNumber,
    changedTerrainCells,
    addedObjects,
    removedObjects,
    movedObjects,
    addedStructures,
    removedStructures,
    movedStructures,
    changedCollisionOverrides,
    changedElevationRegions,
    changedDependencyPins:
      JSON.stringify(fromRev.dependencyPins) !== JSON.stringify(toRev.dependencyPins),
  };
}
