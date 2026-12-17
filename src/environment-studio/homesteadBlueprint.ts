import {
  DEFAULT_LOGICAL_TILE_SIZE,
} from '../spatial/index.ts';
import { cellKey, createDefaultTerrainLayers } from './mapOps.ts';
import type {
  EnvironmentMapProject,
  MapRevision,
  MissingProductionAssetSlot,
  PlacedObjectInstance,
  PlacedStructureInstance,
  TerrainCell,
} from './mapTypes.ts';
import type {
  EnvironmentDefinitionPin,
  EnvironmentObjectRevision,
  ModularStructureRevision,
  TerrainTileSetRevision,
} from './types.ts';

export interface HomesteadSlotBindings {
  terrainSetRevision?: TerrainTileSetRevision;
  objectRevisionsBySlotId?: Record<string, EnvironmentObjectRevision | undefined>;
  structureRevisionsBySlotId?: Record<string, ModularStructureRevision | undefined>;
}

export function buildHomesteadMissingAssetSlots(
  bindings?: HomesteadSlotBindings,
): MissingProductionAssetSlot[] {
  const slots: MissingProductionAssetSlot[] = [
    {
      slotId: 'slot_terrain_homestead',
      role: 'terrain_set',
      title: 'Homestead Overworld Terrain Sheet (32×32)',
      category: 'grass',
      expectedDimensions: { width: 256, height: 256 },
      requiredTileIds: [
        'grass_center',
        'grass_flower_tuft',
        'path_center',
        'path_grass_to_path',
        'water_center',
        'water_west_edge',
        'water_east_edge',
        'raised_bank_center',
        'waterfall_cascade',
      ],
      requiredPartRoles: [],
      notes:
        'Crisp 2D pixel-art RPG tileset with grass variants, winding cobblestone/dirt path + grass transitions, river water + bank edges, raised embankment, and waterfall tiles.',
      boundDefinitionId: bindings?.terrainSetRevision?.terrainSetId ?? null,
      boundRevisionId: bindings?.terrainSetRevision?.revisionId ?? null,
    },
    {
      slotId: 'slot_homestead_cottage',
      role: 'modular_structure',
      title: 'Small Fantasy Cottage (Modular Parts)',
      category: 'house',
      expectedDimensions: { width: 192, height: 192 },
      requiredTileIds: [],
      requiredPartRoles: ['foundation', 'wall', 'door', 'window', 'roof'],
      notes:
        'Non-flattened modular cottage PNGs: stone foundation, timber-framed front wall, wooden door, left/right windows, and pitched roof with overlap fade zone.',
      boundDefinitionId: bindings?.structureRevisionsBySlotId?.slot_homestead_cottage?.structureDefId ?? null,
      boundRevisionId: bindings?.structureRevisionsBySlotId?.slot_homestead_cottage?.revisionId ?? null,
    },
    {
      slotId: 'slot_wooden_bridge',
      role: 'modular_structure',
      title: 'Riverside Wooden Bridge (Modular Deck & Railings)',
      category: 'bridge',
      expectedDimensions: { width: 160, height: 96 },
      requiredTileIds: [],
      requiredPartRoles: ['deck', 'railing'],
      notes:
        'Non-flattened wooden plank bridge with independent deck, far (north) railing, and near (south) railing for actor occlusion.',
      boundDefinitionId: bindings?.structureRevisionsBySlotId?.slot_wooden_bridge?.structureDefId ?? null,
      boundRevisionId: bindings?.structureRevisionsBySlotId?.slot_wooden_bridge?.revisionId ?? null,
    },
    {
      slotId: 'slot_tree_broadleaf',
      role: 'environment_object',
      title: 'Homestead Broadleaf Oak Tree (Transparent PNG)',
      category: 'tree',
      expectedDimensions: { width: 96, height: 128 },
      requiredTileIds: [],
      requiredPartRoles: [],
      notes: 'Trunk-anchored broadleaf tree with transparent background and canopy overlap fade.',
      boundDefinitionId: bindings?.objectRevisionsBySlotId?.slot_tree_broadleaf?.objectDefId ?? null,
      boundRevisionId: bindings?.objectRevisionsBySlotId?.slot_tree_broadleaf?.revisionId ?? null,
    },
    {
      slotId: 'slot_tree_pine',
      role: 'environment_object',
      title: 'Riverside Pine Tree (Transparent PNG)',
      category: 'tree',
      expectedDimensions: { width: 64, height: 112 },
      requiredTileIds: [],
      requiredPartRoles: [],
      notes: 'Trunk-anchored tall pine tree with transparent background.',
      boundDefinitionId: bindings?.objectRevisionsBySlotId?.slot_tree_pine?.objectDefId ?? null,
      boundRevisionId: bindings?.objectRevisionsBySlotId?.slot_tree_pine?.revisionId ?? null,
    },
    {
      slotId: 'slot_rock_boulder',
      role: 'environment_object',
      title: 'Mossy River Rock / Boulder (Transparent PNG)',
      category: 'rock',
      expectedDimensions: { width: 32, height: 32 },
      requiredTileIds: [],
      requiredPartRoles: [],
      notes: 'Grounded mossy stone prop with base collision footprint.',
      boundDefinitionId: bindings?.objectRevisionsBySlotId?.slot_rock_boulder?.objectDefId ?? null,
      boundRevisionId: bindings?.objectRevisionsBySlotId?.slot_rock_boulder?.revisionId ?? null,
    },
    {
      slotId: 'slot_flower_cluster',
      role: 'environment_object',
      title: 'Wildflower Patch (Transparent PNG)',
      category: 'flower',
      expectedDimensions: { width: 32, height: 32 },
      requiredTileIds: [],
      requiredPartRoles: [],
      notes: 'Walkable decorative meadow flowers (collisionShape: none).',
      boundDefinitionId: bindings?.objectRevisionsBySlotId?.slot_flower_cluster?.objectDefId ?? null,
      boundRevisionId: bindings?.objectRevisionsBySlotId?.slot_flower_cluster?.revisionId ?? null,
    },
    {
      slotId: 'slot_bush_shrub',
      role: 'environment_object',
      title: 'Garden Berry Bush (Transparent PNG)',
      category: 'bush',
      expectedDimensions: { width: 40, height: 36 },
      requiredTileIds: [],
      requiredPartRoles: [],
      notes: 'Rounded hedge/shrub prop with small base collision.',
      boundDefinitionId: bindings?.objectRevisionsBySlotId?.slot_bush_shrub?.objectDefId ?? null,
      boundRevisionId: bindings?.objectRevisionsBySlotId?.slot_bush_shrub?.revisionId ?? null,
    },
    {
      slotId: 'slot_signpost_lantern',
      role: 'environment_object',
      title: 'Wooden Signpost & Lantern (Transparent PNG)',
      category: 'signpost',
      expectedDimensions: { width: 32, height: 56 },
      requiredTileIds: [],
      requiredPartRoles: [],
      notes: 'Small roadside signpost/lantern near the bridge approach.',
      boundDefinitionId: bindings?.objectRevisionsBySlotId?.slot_signpost_lantern?.objectDefId ?? null,
      boundRevisionId: bindings?.objectRevisionsBySlotId?.slot_signpost_lantern?.revisionId ?? null,
    },
  ];
  return slots;
}

/**
 * Generates an editable 32×24 (32×32px tiles) "Small Riverside Homestead" map revision.
 * Independently references terrain tiles, placed objects, and modular structures (never flattened).
 * When Stage A definitions are not yet registered/bound, records explicit `missingAssetSlots`
 * and structured modular fallbacks so layout, walkability, elevation, and 2.5D sorting remain inspectable.
 */
export function buildSmallRiversideHomesteadBlueprint(options?: {
  mapId?: string;
  revisionId?: string;
  authorId?: string;
  nowIso?: string;
  bindings?: HomesteadSlotBindings;
}): MapRevision {
  const mapId = options?.mapId ?? 'map-small-riverside-homestead';
  const revisionId = options?.revisionId ?? 'maprev-homestead-1';
  const authorId = options?.authorId ?? 'studio-local-user';
  const createdAt = options?.nowIso ?? new Date().toISOString();
  const bindings = options?.bindings;
  const tset = bindings?.terrainSetRevision;

  const columns = 32;
  const rows = 24;
  const tileWidth = DEFAULT_LOGICAL_TILE_SIZE.width;
  const tileHeight = DEFAULT_LOGICAL_TILE_SIZE.height;

  const layers = createDefaultTerrainLayers();
  const baseLayer = layers.find((l) => l.kind === 'base_ground')!;
  const waterLayer = layers.find((l) => l.kind === 'water')!;
  const transitionLayer = layers.find((l) => l.kind === 'terrain_transitions')!;
  const pathLayer = layers.find((l) => l.kind === 'path_overlay')!;
  const raisedLayer = layers.find((l) => l.kind === 'raised_ground')!;
  const detailsLayer = layers.find((l) => l.kind === 'ground_details')!;

  const makeTerrainCell = (
    col: number,
    row: number,
    tileId: string,
    transitionRole: TerrainCell['transitionRole'] = 'center',
    walkableOverride: TerrainCell['walkableOverride'] = 'inherit',
    elevationTierOffset = 0,
  ): TerrainCell => ({
    col,
    row,
    terrainSetId: tset?.terrainSetId ?? null,
    terrainSetRevisionId: tset?.revisionId ?? null,
    tileId,
    missingAssetSlotId: tset ? null : 'slot_terrain_homestead',
    transitionRole,
    walkableOverride,
    elevationTierOffset,
  });

  // 1. Base grass across the 32×24 homestead valley
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < columns; col += 1) {
      baseLayer.cells[cellKey(col, row)] = makeTerrainCell(col, row, 'grass_center', 'center');
    }
  }

  // 2. Winding river north-to-south (cols ~18..20 with natural bend) + optional waterfall at row 0..1
  const riverSpanForRow = (row: number): [number, number] => {
    if (row <= 4) return [18, 20];
    if (row <= 9) return [17, 19];
    if (row <= 14) return [18, 20];
    if (row <= 19) return [19, 21];
    return [18, 20];
  };

  for (let row = 0; row < rows; row += 1) {
    const [rStart, rEnd] = riverSpanForRow(row);
    for (let col = rStart; col <= rEnd; col += 1) {
      const isWaterfall = row <= 1;
      waterLayer.cells[cellKey(col, row)] = makeTerrainCell(
        col,
        row,
        isWaterfall ? 'waterfall_cascade' : 'water_center',
        'center',
        'water',
      );
    }
    if (rStart - 1 >= 0) {
      transitionLayer.cells[cellKey(rStart - 1, row)] = makeTerrainCell(
        rStart - 1,
        row,
        'water_west_edge',
        'grass_to_waterbank',
      );
    }
    if (rEnd + 1 < columns) {
      transitionLayer.cells[cellKey(rEnd + 1, row)] = makeTerrainCell(
        rEnd + 1,
        row,
        'water_east_edge',
        'grass_to_waterbank',
      );
    }
  }

  // 3. Raised eastern riverbank terrace (cols 22..29, rows 2..8, elevationTier 1)
  for (let row = 2; row <= 8; row += 1) {
    for (let col = 22; col <= 29; col += 1) {
      raisedLayer.cells[cellKey(col, row)] = makeTerrainCell(
        col,
        row,
        'raised_bank_center',
        row === 8 ? 'south_edge' : row === 2 ? 'north_edge' : 'center',
        'inherit',
        1,
      );
    }
  }

  // 4. Winding cobblestone/dirt path from cottage front door (col 9, row 10) across bridge (row 12) to east edge (col 31, row 14)
  const pathCoords: Array<[number, number]> = [
    [9, 10],
    [9, 11],
    [9, 12],
    [10, 12],
    [11, 12],
    [12, 12],
    [13, 12],
    [14, 12],
    [15, 12],
    [16, 12],
    [17, 12],
    // Bridge spans 17..21 on row 12
    [21, 12],
    [22, 12],
    [23, 12],
    [24, 12],
    [25, 13],
    [26, 13],
    [27, 13],
    [28, 14],
    [29, 14],
    [30, 14],
    [31, 14],
    // Side garden spur toward south clearing
    [11, 13],
    [11, 14],
    [11, 15],
  ];
  for (const [col, row] of pathCoords) {
    pathLayer.cells[cellKey(col, row)] = makeTerrainCell(
      col,
      row,
      'path_center',
      'grass_to_path',
      'walkable',
    );
  }

  // Subtle grass detail tufts on meadow tiles
  for (const [col, row] of [
    [3, 4],
    [4, 14],
    [13, 6],
    [15, 17],
    [25, 17],
    [28, 6],
  ]) {
    detailsLayer.cells[cellKey(col, row)] = makeTerrainCell(
      col,
      row,
      'grass_flower_tuft',
      'center',
      'walkable',
    );
  }

  // 5. Modular Structures: Cottage + Wooden Bridge
  const cottageRev = bindings?.structureRevisionsBySlotId?.slot_homestead_cottage;
  const bridgeRev = bindings?.structureRevisionsBySlotId?.slot_wooden_bridge;

  const placedStructures: PlacedStructureInstance[] = [
    {
      instanceId: 'str_homestead_cottage',
      label: 'Riverside Cottage',
      structureDefId: cottageRev?.structureDefId ?? null,
      structureRevisionId: cottageRev?.revisionId ?? null,
      missingAssetSlotId: cottageRev ? null : 'slot_homestead_cottage',
      blueprintFallback: cottageRev
        ? null
        : {
            category: 'house',
            footprintWidth: 192,
            footprintHeight: 160,
            groundAnchorX: 0,
            groundAnchorY: 0,
            entranceSockets: [
              {
                socketId: 'front_door',
                label: 'Front Doorway',
                localX: 80,
                localY: 160,
                width: 32,
                height: 16,
              },
            ],
            parts: [
              {
                partId: 'part_cottage_foundation',
                label: 'Stone Foundation',
                role: 'foundation',
                localX: 0,
                localY: 128,
                width: 192,
                height: 32,
                localDepthOffset: 0,
                renderBand: 'y_sorted_actors',
                elevationTierOffset: 0,
                collisionOverride: { shape: 'rect', offsetX: 0, offsetY: 0, width: 192, height: 32 },
                walkableDeck: false,
                overlapBehavior: null,
                visibleByDefault: true,
                colorHint: '#64748b',
              },
              {
                partId: 'part_cottage_wall',
                label: 'Timber Front Wall',
                role: 'wall',
                localX: 0,
                localY: 64,
                width: 192,
                height: 96,
                localDepthOffset: 0,
                renderBand: 'y_sorted_actors',
                elevationTierOffset: 0,
                collisionOverride: { shape: 'rect', offsetX: 0, offsetY: 0, width: 192, height: 96 },
                walkableDeck: false,
                overlapBehavior: null,
                visibleByDefault: true,
                colorHint: '#d6bfa3',
              },
              {
                partId: 'part_cottage_door',
                label: 'Wooden Front Door',
                role: 'door',
                localX: 80,
                localY: 112,
                width: 32,
                height: 48,
                localDepthOffset: 0,
                renderBand: 'y_sorted_actors',
                elevationTierOffset: 0,
                collisionOverride: null,
                walkableDeck: false,
                overlapBehavior: null,
                visibleByDefault: true,
                colorHint: '#7c4a2d',
              },
              {
                partId: 'part_cottage_window_left',
                label: 'Left Window',
                role: 'window',
                localX: 28,
                localY: 88,
                width: 28,
                height: 28,
                localDepthOffset: 44,
                renderBand: 'y_sorted_actors',
                elevationTierOffset: 0,
                collisionOverride: null,
                walkableDeck: false,
                overlapBehavior: null,
                visibleByDefault: true,
                colorHint: '#bae6fd',
              },
              {
                partId: 'part_cottage_window_right',
                label: 'Right Window',
                role: 'window',
                localX: 136,
                localY: 88,
                width: 28,
                height: 28,
                localDepthOffset: 44,
                renderBand: 'y_sorted_actors',
                elevationTierOffset: 0,
                collisionOverride: null,
                walkableDeck: false,
                overlapBehavior: null,
                visibleByDefault: true,
                colorHint: '#bae6fd',
              },
              {
                partId: 'part_cottage_roof',
                label: 'Terracotta Pitched Roof',
                role: 'roof',
                localX: -8,
                localY: 0,
                width: 208,
                height: 92,
                localDepthOffset: 0,
                renderBand: 'overhead_canopy',
                elevationTierOffset: 0,
                collisionOverride: null,
                walkableDeck: false,
                overlapBehavior: {
                  fadeOnActorOverlap: true,
                  fadedOpacity: 0.35,
                  overlapZoneRect: { offsetX: 0, offsetY: -24, width: 208, height: 116 },
                },
                visibleByDefault: true,
                colorHint: '#b45309',
              },
            ],
          },
      worldX: 208, // cols 6.5..12.5
      worldY: 160, // rows 5..10 (door aligns with col 9, row 10)
      scale: 1,
      depthOffset: 0,
      elevationTier: 0,
      visible: true,
      snapToGrid: true,
      partOverrides: [],
    },
    {
      instanceId: 'str_wooden_bridge',
      label: 'Wooden River Bridge',
      structureDefId: bridgeRev?.structureDefId ?? null,
      structureRevisionId: bridgeRev?.revisionId ?? null,
      missingAssetSlotId: bridgeRev ? null : 'slot_wooden_bridge',
      blueprintFallback: bridgeRev
        ? null
        : {
            category: 'bridge',
            footprintWidth: 160,
            footprintHeight: 96,
            groundAnchorX: 0,
            groundAnchorY: 0,
            entranceSockets: [],
            parts: [
              {
                partId: 'part_bridge_deck',
                label: 'Wooden Bridge Deck',
                role: 'deck',
                localX: 0,
                localY: 16,
                width: 160,
                height: 64,
                localDepthOffset: 0,
                renderBand: 'ground_overlay',
                elevationTierOffset: 0,
                collisionOverride: null,
                walkableDeck: true,
                overlapBehavior: null,
                visibleByDefault: true,
                colorHint: '#92400e',
              },
              {
                partId: 'part_bridge_far_railing',
                label: 'North Far Railing',
                role: 'railing',
                localX: 0,
                localY: 6,
                width: 160,
                height: 14,
                localDepthOffset: 0,
                renderBand: 'y_sorted_actors',
                elevationTierOffset: 0,
                collisionOverride: { shape: 'rect', offsetX: 0, offsetY: 0, width: 160, height: 14 },
                walkableDeck: false,
                overlapBehavior: null,
                visibleByDefault: true,
                colorHint: '#78350f',
              },
              {
                partId: 'part_bridge_near_railing',
                label: 'South Near Railing',
                role: 'railing',
                localX: 0,
                localY: 74,
                width: 160,
                height: 16,
                localDepthOffset: 0,
                renderBand: 'y_sorted_actors',
                elevationTierOffset: 0,
                collisionOverride: { shape: 'rect', offsetX: 0, offsetY: 0, width: 160, height: 16 },
                walkableDeck: false,
                overlapBehavior: null,
                visibleByDefault: true,
                colorHint: '#78350f',
              },
            ],
          },
      worldX: 544, // col 17
      worldY: 352, // row 11 (bridge center at row 12 -> Y=384..416)
      scale: 1,
      depthOffset: 0,
      elevationTier: 1,
      visible: true,
      snapToGrid: true,
      partOverrides: [],
    },
  ];

  // 6. Placed Environment Objects: Trees, Rocks, Flowers, Bushes, Signpost
  const makeObjectFallback = (
    slotId: string,
    instanceId: string,
    label: string,
    worldX: number,
    worldY: number,
    elevationTier = 0,
  ): PlacedObjectInstance => {
    const rev = bindings?.objectRevisionsBySlotId?.[slotId];
    const base = {
      instanceId,
      label,
      objectDefId: rev?.objectDefId ?? null,
      objectRevisionId: rev?.revisionId ?? null,
      missingAssetSlotId: rev ? null : slotId,
      worldX,
      worldY,
      scale: 1,
      orientation: 'none',
      depthOffset: 0,
      elevationTier,
      visible: true,
      snapToGrid: false,
    };

    if (rev) {
      return { ...base, blueprintFallback: null };
    }

    switch (slotId) {
      case 'slot_tree_broadleaf':
        return {
          ...base,
          blueprintFallback: {
            category: 'tree',
            visualWidth: 96,
            visualHeight: 128,
            groundAnchorX: 48,
            groundAnchorY: 120,
            collisionShape: { shape: 'circle', offsetX: 0, offsetY: -8, radius: 12 },
            renderBand: 'y_sorted_actors',
            overlapBehavior: {
              fadeOnActorOverlap: true,
              fadedOpacity: 0.4,
              overlapZoneRect: { offsetX: -40, offsetY: -116, width: 80, height: 84 },
            },
            colorHint: '#15803d',
          },
        };
      case 'slot_tree_pine':
        return {
          ...base,
          blueprintFallback: {
            category: 'tree',
            visualWidth: 64,
            visualHeight: 112,
            groundAnchorX: 32,
            groundAnchorY: 106,
            collisionShape: { shape: 'circle', offsetX: 0, offsetY: -6, radius: 10 },
            renderBand: 'y_sorted_actors',
            overlapBehavior: {
              fadeOnActorOverlap: true,
              fadedOpacity: 0.4,
              overlapZoneRect: { offsetX: -28, offsetY: -104, width: 56, height: 76 },
            },
            colorHint: '#166534',
          },
        };
      case 'slot_rock_boulder':
        return {
          ...base,
          blueprintFallback: {
            category: 'rock',
            visualWidth: 32,
            visualHeight: 32,
            groundAnchorX: 16,
            groundAnchorY: 28,
            collisionShape: { shape: 'circle', offsetX: 0, offsetY: -6, radius: 11 },
            renderBand: 'y_sorted_actors',
            overlapBehavior: { fadeOnActorOverlap: false, fadedOpacity: 0.35, overlapZoneRect: null },
            colorHint: '#94a3b8',
          },
        };
      case 'slot_flower_cluster':
        return {
          ...base,
          blueprintFallback: {
            category: 'flower',
            visualWidth: 32,
            visualHeight: 32,
            groundAnchorX: 16,
            groundAnchorY: 24,
            collisionShape: { shape: 'none' },
            renderBand: 'ground_overlay',
            overlapBehavior: { fadeOnActorOverlap: false, fadedOpacity: 0.35, overlapZoneRect: null },
            colorHint: '#f472b6',
          },
        };
      case 'slot_bush_shrub':
        return {
          ...base,
          blueprintFallback: {
            category: 'bush',
            visualWidth: 40,
            visualHeight: 36,
            groundAnchorX: 20,
            groundAnchorY: 32,
            collisionShape: { shape: 'circle', offsetX: 0, offsetY: -8, radius: 13 },
            renderBand: 'y_sorted_actors',
            overlapBehavior: { fadeOnActorOverlap: false, fadedOpacity: 0.35, overlapZoneRect: null },
            colorHint: '#22c55e',
          },
        };
      default:
        return {
          ...base,
          blueprintFallback: {
            category: 'signpost',
            visualWidth: 32,
            visualHeight: 56,
            groundAnchorX: 16,
            groundAnchorY: 52,
            collisionShape: { shape: 'rect', offsetX: -6, offsetY: -8, width: 12, height: 10 },
            renderBand: 'y_sorted_actors',
            overlapBehavior: { fadeOnActorOverlap: false, fadedOpacity: 0.35, overlapZoneRect: null },
            colorHint: '#d97706',
          },
        };
    }
  };

  const placedObjects: PlacedObjectInstance[] = [
    makeObjectFallback('slot_tree_broadleaf', 'obj_oak_west', 'Homestead West Oak', 140, 260, 0),
    makeObjectFallback('slot_tree_broadleaf', 'obj_oak_north', 'North Orchard Oak', 440, 176, 0),
    makeObjectFallback('slot_tree_pine', 'obj_pine_river_west', 'Riverside Pine', 504, 296, 0),
    makeObjectFallback('slot_tree_broadleaf', 'obj_oak_south', 'South Meadow Oak', 250, 560, 0),
    makeObjectFallback('slot_tree_pine', 'obj_pine_east_bank', 'East Terrace Pine', 840, 200, 1),
    makeObjectFallback('slot_rock_boulder', 'obj_rock_river_1', 'Riverbank Boulder North', 518, 204, 0),
    makeObjectFallback('slot_rock_boulder', 'obj_rock_river_2', 'Riverbank Boulder South', 690, 540, 0),
    makeObjectFallback('slot_rock_boulder', 'obj_rock_meadow', 'Meadow Stone', 176, 460, 0),
    makeObjectFallback('slot_flower_cluster', 'obj_flowers_cottage_1', 'Cottage Garden Flowers', 240, 356, 0),
    makeObjectFallback('slot_flower_cluster', 'obj_flowers_cottage_2', 'Pathside Wildflowers', 420, 444, 0),
    makeObjectFallback('slot_flower_cluster', 'obj_flowers_east', 'East Bank Daisies', 780, 496, 0),
    makeObjectFallback('slot_bush_shrub', 'obj_bush_garden_1', 'Cottage Hedge West', 196, 336, 0),
    makeObjectFallback('slot_bush_shrub', 'obj_bush_garden_2', 'Cottage Hedge East', 404, 336, 0),
    makeObjectFallback('slot_signpost_lantern', 'obj_signpost_bridge', 'Bridge Approach Lantern', 512, 376, 0),
  ];

  // 7. Bridge Deck Walkability Overrides over Water (col 17..21, row 12 at tier 1)
  const cellOverrides = [];
  for (let col = 17; col <= 21; col += 1) {
    cellOverrides.push({
      col,
      row: 12,
      mode: 'bridge_deck_walkable' as const,
      elevationTier: 1,
      notes: 'Wooden bridge deck spans river channel cleanly at tier 1.',
    });
  }

  // 8. Elevation Regions & Ramp for Raised East Riverbank + Bridge Deck
  const elevationData = {
    regions: [
      {
        regionId: 'elev_east_bank_terrace',
        label: 'East Riverbank Terrace',
        rect: { x: 22 * tileWidth, y: 2 * tileHeight, width: 8 * tileWidth, height: 7 * tileHeight },
        elevationTier: 1,
        elevationPx: 16,
        walkableSurfaceElevationPx: 16,
        notes: 'Raised riverbank overlooking the cottage and wooden bridge.',
      },
      {
        regionId: 'elev_wooden_bridge_deck',
        label: 'Wooden Bridge Span',
        rect: { x: 17 * tileWidth, y: 11 * tileHeight, width: 5 * tileWidth, height: 3 * tileHeight },
        elevationTier: 1,
        elevationPx: 16,
        walkableSurfaceElevationPx: 16,
        notes: 'Elevated wooden bridge crossing river channel.',
      },
    ],
    ramps: [
      {
        rampId: 'ramp_east_bank_stair',
        label: 'East Terrace Path Ramp',
        rect: { x: 24 * tileWidth, y: 9 * tileHeight, width: 2 * tileWidth, height: 2 * tileHeight },
        fromTier: 1,
        toTier: 0,
        axis: 'north_south' as const,
        notes: 'Sloped dirt ramp connecting east terrace down to bridge road.',
      },
    ],
  };

  // 9. Dependency pins for any bound Stage A definitions
  const pinMap = new Map<string, EnvironmentDefinitionPin>();
  if (tset) {
    pinMap.set(`terrain_set:${tset.terrainSetId}:${tset.revisionId}`, {
      definitionKind: 'terrain_set',
      definitionId: tset.terrainSetId,
      revisionId: tset.revisionId,
      revisionNumber: tset.revisionNumber,
      referencedAssets: tset.referencedAssets,
    });
  }
  for (const rev of Object.values(bindings?.objectRevisionsBySlotId ?? {})) {
    if (!rev) continue;
    pinMap.set(`environment_object:${rev.objectDefId}:${rev.revisionId}`, {
      definitionKind: 'environment_object',
      definitionId: rev.objectDefId,
      revisionId: rev.revisionId,
      revisionNumber: rev.revisionNumber,
      referencedAssets: rev.referencedAssets,
    });
  }
  for (const rev of Object.values(bindings?.structureRevisionsBySlotId ?? {})) {
    if (!rev) continue;
    pinMap.set(`modular_structure:${rev.structureDefId}:${rev.revisionId}`, {
      definitionKind: 'modular_structure',
      definitionId: rev.structureDefId,
      revisionId: rev.revisionId,
      revisionNumber: rev.revisionNumber,
      referencedAssets: rev.referencedAssets,
    });
  }

  return {
    mapId,
    revisionId,
    revisionNumber: 1,
    parentRevisionId: null,
    createdAt,
    authorId,
    operation: 'create',
    summary: 'Initial Small Riverside Homestead blueprint with cottage, river, bridge, path, trees, and meadow details.',
    gridConfig: {
      tileWidth,
      tileHeight,
      columns,
      rows,
    },
    terrainLayers: layers,
    placedObjects,
    placedStructures,
    collisionData: {
      cellOverrides,
      regions: [],
    },
    elevationData,
    spawnPoints: [
      {
        spawnId: 'spawn_homestead_front',
        label: 'Cottage Front Path',
        worldX: 304,
        worldY: 368,
        elevationTier: 0,
        facingDirection: 'S',
      },
    ],
    dependencyPins: Array.from(pinMap.values()),
    missingAssetSlots: buildHomesteadMissingAssetSlots(bindings),
    notes:
      'Editable 2.5D Small Riverside Homestead composition. Bind registered Stage A terrain, object, and modular structure definitions to replace modular slot placeholders with verified transparent pixel-art PNGs.',
  };
}

export function buildSmallRiversideHomesteadProjectSeed(options?: {
  authorId?: string;
  bindings?: HomesteadSlotBindings;
}): Omit<EnvironmentMapProject, 'mapId' | 'createdAt' | 'updatedAt' | 'currentRevision' | 'currentRevisionId' | 'revisions' | 'provenance'> & {
  initialRevision: MapRevision;
} {
  const rev = buildSmallRiversideHomesteadBlueprint({
    authorId: options?.authorId,
    bindings: options?.bindings,
  });
  return {
    title: 'Small Riverside Homestead',
    slug: 'small-riverside-homestead',
    description:
      'Original 2.5D fantasy RPG riverside homestead with modular cottage, wooden river bridge, winding cobblestone path, broadleaf/pine trees, and meadow props.',
    tags: ['homestead', 'riverside', 'stage-b', '2.5d'],
    initialRevision: rev,
  };
}
