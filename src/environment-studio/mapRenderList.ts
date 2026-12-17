import {
  type RenderBand,
  computeOverlapFadeOpacity,
  sortSpatialRenderables,
} from '../spatial/index.ts';
import type {
  MapDefinitionsLookup,
  MapGridConfig,
  MapRevision,
  TerrainTransitionRole,
} from './mapTypes.ts';

export interface MapViewportWorldRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VisibleTileBounds {
  minCol: number;
  maxCol: number;
  minRow: number;
  maxRow: number;
}

export function computeVisibleTileBounds(
  viewport: MapViewportWorldRect | null | undefined,
  grid: MapGridConfig,
  padTiles = 1,
): VisibleTileBounds {
  if (!viewport) {
    return {
      minCol: 0,
      maxCol: grid.columns - 1,
      minRow: 0,
      maxRow: grid.rows - 1,
    };
  }
  const minCol = Math.max(0, Math.floor(viewport.x / grid.tileWidth) - padTiles);
  const maxCol = Math.min(
    grid.columns - 1,
    Math.floor((viewport.x + viewport.width) / grid.tileWidth) + padTiles,
  );
  const minRow = Math.max(0, Math.floor(viewport.y / grid.tileHeight) - padTiles);
  const maxRow = Math.min(
    grid.rows - 1,
    Math.floor((viewport.y + viewport.height) / grid.tileHeight) + padTiles,
  );
  return { minCol, maxCol, minRow, maxRow };
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

export interface MapDepthTestActor {
  actorId: string;
  label: string;
  worldX: number;
  worldY: number;
  elevationTier: number;
  width?: number;
  height?: number;
}

export interface MapRenderCommandBase {
  kind:
    | 'terrain_cell'
    | 'object_sprite'
    | 'object_placeholder'
    | 'structure_part_sprite'
    | 'structure_part_placeholder'
    | 'test_actor';
  stableId: string;
  renderBand: RenderBand;
  elevationTier: number;
  worldGroundX: number;
  worldGroundY: number;
  depthOffsetY: number;
  depthBias: number;
  tieBreaker: number;
  drawX: number;
  drawY: number;
  drawWidth: number;
  drawHeight: number;
  opacity: number;
  faded: boolean;
}

export interface TerrainCellRenderCommand extends MapRenderCommandBase {
  kind: 'terrain_cell';
  layerId: string;
  layerKind: string;
  col: number;
  row: number;
  tileId: string;
  transitionRole: TerrainTransitionRole;
  sourceBlobSha256: string | null;
  sourceRegion: { x: number; y: number; width: number; height: number } | null;
  missingSlotId: string | null;
}

export interface ObjectSpriteRenderCommand extends MapRenderCommandBase {
  kind: 'object_sprite';
  instanceId: string;
  label: string;
  sourceBlobSha256: string;
  sourceRegion: { x: number; y: number; width: number; height: number };
}

export interface ObjectPlaceholderRenderCommand extends MapRenderCommandBase {
  kind: 'object_placeholder';
  instanceId: string;
  label: string;
  category: string;
  colorHint: string;
  missingSlotId: string | null;
}

export interface StructurePartSpriteRenderCommand extends MapRenderCommandBase {
  kind: 'structure_part_sprite';
  instanceId: string;
  partId: string;
  role: string;
  label: string;
  sourceBlobSha256: string;
  sourceRegion: { x: number; y: number; width: number; height: number };
}

export interface StructurePartPlaceholderRenderCommand extends MapRenderCommandBase {
  kind: 'structure_part_placeholder';
  instanceId: string;
  partId: string;
  role: string;
  label: string;
  colorHint: string;
  missingSlotId: string | null;
}

export interface TestActorRenderCommand extends MapRenderCommandBase {
  kind: 'test_actor';
  actorId: string;
  label: string;
}

export type MapRenderCommand =
  | TerrainCellRenderCommand
  | ObjectSpriteRenderCommand
  | ObjectPlaceholderRenderCommand
  | StructurePartSpriteRenderCommand
  | StructurePartPlaceholderRenderCommand
  | TestActorRenderCommand;

function getRoleDefaultDepthBias(role: string): number {
  switch (role) {
    case 'foundation':
      return -20;
    case 'deck':
      return -50;
    case 'wall':
      return 0;
    case 'door':
    case 'window':
      return 5;
    case 'stairs':
      return -10;
    case 'railing':
      return 12;
    case 'roof':
      return 40;
    default:
      return 2;
  }
}

/**
 * Generates a deterministically 2.5D-sorted render list using shared `src/spatial` sorting rules.
 * - Performs viewport culling so off-screen terrain tiles, objects, and structures are skipped cleanly.
 * - Never infers ground anchors or depth offsets from raw image dimensions: all anchors come from
 *   explicit definition metadata or blueprint fallbacks.
 */
export function buildMapRenderCommands(params: {
  revision: MapRevision;
  lookup: MapDefinitionsLookup;
  viewport?: MapViewportWorldRect | null;
  testActors?: readonly MapDepthTestActor[];
}): MapRenderCommand[] {
  const { revision, lookup, viewport, testActors = [] } = params;
  const { gridConfig } = revision;
  const commands: MapRenderCommand[] = [];
  const visibleTileBounds = computeVisibleTileBounds(viewport, gridConfig, 1);
  const cullRect = viewport
    ? {
        x: viewport.x - 128,
        y: viewport.y - 192,
        width: viewport.width + 256,
        height: viewport.height + 320,
      }
    : null;

  // 1. Visible terrain cells
  for (const layer of revision.terrainLayers) {
    if (!layer.visible) continue;
    for (const cell of Object.values(layer.cells)) {
      if (
        cell.col < visibleTileBounds.minCol ||
        cell.col > visibleTileBounds.maxCol ||
        cell.row < visibleTileBounds.minRow ||
        cell.row > visibleTileBounds.maxRow
      ) {
        continue;
      }

      const tset = cell.terrainSetRevisionId
        ? lookup.terrainSetsByRevisionId[cell.terrainSetRevisionId]
        : undefined;
      const tileDef = tset?.tiles.find((t) => t.tileId === cell.tileId);
      const drawX = cell.col * gridConfig.tileWidth;
      const elevationTier = (tileDef?.elevation.elevationTier ?? 0) + cell.elevationTierOffset;
      const elevationPx = tileDef?.elevation.elevationPx ?? elevationTier * 16;
      const drawY = cell.row * gridConfig.tileHeight - elevationPx;

      commands.push({
        kind: 'terrain_cell',
        stableId: `tcell:${layer.zOrder}:${layer.layerId}:${cell.col}:${cell.row}`,
        renderBand: tileDef?.renderBand ?? layer.renderBand,
        elevationTier,
        worldGroundX: drawX,
        worldGroundY: (cell.row + 1) * gridConfig.tileHeight,
        depthOffsetY: 0,
        depthBias: layer.zOrder,
        tieBreaker: cell.col + cell.row * 1000,
        drawX,
        drawY,
        drawWidth: gridConfig.tileWidth,
        drawHeight: gridConfig.tileHeight,
        opacity: 1,
        faded: false,
        layerId: layer.layerId,
        layerKind: layer.kind,
        col: cell.col,
        row: cell.row,
        tileId: cell.tileId,
        transitionRole: cell.transitionRole,
        sourceBlobSha256: tset?.sourceAsset.sourceBlobSha256 ?? null,
        sourceRegion: tileDef?.sourceRegion ?? null,
        missingSlotId: cell.missingAssetSlotId,
      });
    }
  }

  // 2. Placed objects
  for (let i = 0; i < revision.placedObjects.length; i += 1) {
    const obj = revision.placedObjects[i];
    if (!obj.visible) continue;
    const defRev = obj.objectRevisionId ? lookup.objectsByRevisionId[obj.objectRevisionId] : undefined;

    if (defRev) {
      const reg = defRev.sourceAsset.sourceRegion ?? {
        x: 0,
        y: 0,
        width: defRev.sourceAsset.naturalDimensions.width,
        height: defRev.sourceAsset.naturalDimensions.height,
      };
      const effScale = obj.scale * defRev.defaultScale;
      const drawW = Math.round(reg.width * effScale);
      const drawH = Math.round(reg.height * effScale);
      const drawX = Math.round(obj.worldX - defRev.groundAnchor.x * effScale);
      const elevPx = defRev.elevation.elevationPx + obj.elevationTier * 16;
      const drawY = Math.round(obj.worldY - defRev.groundAnchor.y * effScale - elevPx);

      if (cullRect && !rectsOverlap({ x: drawX, y: drawY, width: drawW, height: drawH }, cullRect)) {
        continue;
      }

      let opacity = 1;
      let faded = false;
      for (const actor of testActors) {
        const res = computeOverlapFadeOpacity({
          behavior: defRev.overlapBehavior,
          entityGroundOrigin: { x: obj.worldX, y: obj.worldY },
          actorGroundPoint: { x: actor.worldX, y: actor.worldY },
          actorElevationTier: actor.elevationTier,
          entityElevationTier: obj.elevationTier,
          defaultBounds: {
            offsetX: -defRev.groundAnchor.x * effScale,
            offsetY: -defRev.groundAnchor.y * effScale,
            width: drawW,
            height: drawH,
          },
        });
        if (res.faded) {
          opacity = Math.min(opacity, res.opacity);
          faded = true;
        }
      }

      commands.push({
        kind: 'object_sprite',
        stableId: `obj:${obj.instanceId}`,
        renderBand: defRev.renderBand,
        elevationTier: obj.elevationTier,
        worldGroundX: obj.worldX,
        worldGroundY: obj.worldY,
        depthOffsetY: defRev.depthAnchor.offsetY + obj.depthOffset,
        depthBias: defRev.depthAnchor.depthBias,
        tieBreaker: defRev.depthAnchor.tieBreaker + i,
        drawX,
        drawY,
        drawWidth: drawW,
        drawHeight: drawH,
        opacity,
        faded,
        instanceId: obj.instanceId,
        label: obj.label,
        sourceBlobSha256: defRev.sourceAsset.sourceBlobSha256,
        sourceRegion: reg,
      });
    } else if (obj.blueprintFallback) {
      const fb = obj.blueprintFallback;
      const drawW = Math.round(fb.visualWidth * obj.scale);
      const drawH = Math.round(fb.visualHeight * obj.scale);
      const drawX = Math.round(obj.worldX - fb.groundAnchorX * obj.scale);
      const drawY = Math.round(obj.worldY - fb.groundAnchorY * obj.scale - obj.elevationTier * 16);

      if (cullRect && !rectsOverlap({ x: drawX, y: drawY, width: drawW, height: drawH }, cullRect)) {
        continue;
      }

      let opacity = 1;
      let faded = false;
      for (const actor of testActors) {
        const res = computeOverlapFadeOpacity({
          behavior: fb.overlapBehavior,
          entityGroundOrigin: { x: obj.worldX, y: obj.worldY },
          actorGroundPoint: { x: actor.worldX, y: actor.worldY },
          actorElevationTier: actor.elevationTier,
          entityElevationTier: obj.elevationTier,
          defaultBounds: {
            offsetX: -fb.groundAnchorX * obj.scale,
            offsetY: -fb.groundAnchorY * obj.scale,
            width: drawW,
            height: drawH,
          },
        });
        if (res.faded) {
          opacity = Math.min(opacity, res.opacity);
          faded = true;
        }
      }

      commands.push({
        kind: 'object_placeholder',
        stableId: `obj:${obj.instanceId}`,
        renderBand: fb.renderBand,
        elevationTier: obj.elevationTier,
        worldGroundX: obj.worldX,
        worldGroundY: obj.worldY,
        depthOffsetY: obj.depthOffset,
        depthBias: 0,
        tieBreaker: i,
        drawX,
        drawY,
        drawWidth: drawW,
        drawHeight: drawH,
        opacity,
        faded,
        instanceId: obj.instanceId,
        label: obj.label,
        category: fb.category,
        colorHint: fb.colorHint,
        missingSlotId: obj.missingAssetSlotId,
      });
    }
  }

  // 3. Placed modular structures (each part rendered independently so occlusion works)
  for (let sIdx = 0; sIdx < revision.placedStructures.length; sIdx += 1) {
    const st = revision.placedStructures[sIdx];
    if (!st.visible) continue;
    const defRev = st.structureRevisionId
      ? lookup.structuresByRevisionId[st.structureRevisionId]
      : undefined;

    if (defRev) {
      for (let pIdx = 0; pIdx < defRev.parts.length; pIdx += 1) {
        const part = defRev.parts[pIdx];
        const override = st.partOverrides.find((o) => o.partId === part.partId);
        if (!(override?.visible ?? part.visibleByDefault)) continue;

        const reg = part.sourceAsset.sourceRegion ?? {
          x: 0,
          y: 0,
          width: part.sourceAsset.naturalDimensions.width,
          height: part.sourceAsset.naturalDimensions.height,
        };
        const partTier =
          st.elevationTier + (override?.elevationTierOffsetOverride ?? part.elevationTierOffset);
        const drawW = Math.round(reg.width * st.scale);
        const drawH = Math.round(reg.height * st.scale);
        const drawX = Math.round(st.worldX + part.localX * st.scale);
        const partGroundY = st.worldY + (part.localY + reg.height) * st.scale;
        const drawY = Math.round(
          st.worldY + part.localY * st.scale - (defRev.elevation.elevationPx + st.elevationTier * 16),
        );

        if (cullRect && !rectsOverlap({ x: drawX, y: drawY, width: drawW, height: drawH }, cullRect)) {
          continue;
        }

        const behavior = part.overlapBehavior ?? defRev.defaultOverlapBehavior;
        let opacity = 1;
        let faded = false;
        if (behavior.fadeOnActorOverlap && part.role === 'roof') {
          for (const actor of testActors) {
            const res = computeOverlapFadeOpacity({
              behavior,
              entityGroundOrigin: { x: drawX, y: st.worldY + part.localY * st.scale },
              actorGroundPoint: { x: actor.worldX, y: actor.worldY },
              actorElevationTier: actor.elevationTier,
              entityElevationTier: partTier,
              defaultBounds: { offsetX: 0, offsetY: 0, width: drawW, height: drawH },
            });
            if (res.faded) {
              opacity = Math.min(opacity, res.opacity);
              faded = true;
            }
          }
        }

        commands.push({
          kind: 'structure_part_sprite',
          stableId: `struct:${st.instanceId}:${part.partId}`,
          renderBand: part.renderBand,
          elevationTier: partTier,
          worldGroundX: drawX,
          worldGroundY: partGroundY,
          depthOffsetY:
            (override?.localDepthOffsetOverride ?? part.localDepthOffset) + st.depthOffset,
          depthBias: getRoleDefaultDepthBias(part.role),
          tieBreaker: sIdx * 100 + pIdx,
          drawX,
          drawY,
          drawWidth: drawW,
          drawHeight: drawH,
          opacity,
          faded,
          instanceId: st.instanceId,
          partId: part.partId,
          role: part.role,
          label: part.label,
          sourceBlobSha256: part.sourceAsset.sourceBlobSha256,
          sourceRegion: reg,
        });
      }
    } else if (st.blueprintFallback) {
      const fb = st.blueprintFallback;
      for (let pIdx = 0; pIdx < fb.parts.length; pIdx += 1) {
        const part = fb.parts[pIdx];
        const override = st.partOverrides.find((o) => o.partId === part.partId);
        if (!(override?.visible ?? part.visibleByDefault)) continue;

        const partTier =
          st.elevationTier + (override?.elevationTierOffsetOverride ?? part.elevationTierOffset);
        const drawW = Math.round(part.width * st.scale);
        const drawH = Math.round(part.height * st.scale);
        const drawX = Math.round(st.worldX + part.localX * st.scale);
        const partGroundY = st.worldY + (part.localY + part.height) * st.scale;
        const drawY = Math.round(st.worldY + part.localY * st.scale - partTier * 16);

        if (cullRect && !rectsOverlap({ x: drawX, y: drawY, width: drawW, height: drawH }, cullRect)) {
          continue;
        }

        let opacity = 1;
        let faded = false;
        if (part.overlapBehavior?.fadeOnActorOverlap) {
          for (const actor of testActors) {
            const res = computeOverlapFadeOpacity({
              behavior: part.overlapBehavior,
              entityGroundOrigin: { x: drawX, y: st.worldY + part.localY * st.scale },
              actorGroundPoint: { x: actor.worldX, y: actor.worldY },
              actorElevationTier: actor.elevationTier,
              entityElevationTier: partTier,
              defaultBounds: { offsetX: 0, offsetY: 0, width: drawW, height: drawH },
            });
            if (res.faded) {
              opacity = Math.min(opacity, res.opacity);
              faded = true;
            }
          }
        }

        commands.push({
          kind: 'structure_part_placeholder',
          stableId: `struct:${st.instanceId}:${part.partId}`,
          renderBand: part.renderBand,
          elevationTier: partTier,
          worldGroundX: drawX,
          worldGroundY: partGroundY,
          depthOffsetY:
            (override?.localDepthOffsetOverride ?? part.localDepthOffset) + st.depthOffset,
          depthBias: getRoleDefaultDepthBias(part.role),
          tieBreaker: sIdx * 100 + pIdx,
          drawX,
          drawY,
          drawWidth: drawW,
          drawHeight: drawH,
          opacity,
          faded,
          instanceId: st.instanceId,
          partId: part.partId,
          role: part.role,
          label: part.label,
          colorHint: part.colorHint,
          missingSlotId: st.missingAssetSlotId,
        });
      }
    }
  }

  // 4. Optional depth-test actors (for depth-order preview inspection in Composer)
  for (let aIdx = 0; aIdx < testActors.length; aIdx += 1) {
    const actor = testActors[aIdx];
    const w = actor.width ?? 28;
    const h = actor.height ?? 44;
    const drawX = Math.round(actor.worldX - w / 2);
    const drawY = Math.round(actor.worldY - h - actor.elevationTier * 16);

    if (cullRect && !rectsOverlap({ x: drawX, y: drawY, width: w, height: h }, cullRect)) {
      continue;
    }

    commands.push({
      kind: 'test_actor',
      stableId: `actor:${actor.actorId}`,
      renderBand: 'y_sorted_actors',
      elevationTier: actor.elevationTier,
      worldGroundX: actor.worldX,
      worldGroundY: actor.worldY,
      depthOffsetY: 0,
      depthBias: 0,
      tieBreaker: aIdx,
      drawX,
      drawY,
      drawWidth: w,
      drawHeight: h,
      opacity: 1,
      faded: false,
      actorId: actor.actorId,
      label: actor.label,
    });
  }

  return sortSpatialRenderables(commands, (cmd) => ({
    stableId: cmd.stableId,
    renderBand: cmd.renderBand,
    elevationTier: cmd.elevationTier,
    worldGroundX: cmd.worldGroundX,
    worldGroundY: cmd.worldGroundY,
    depthOffsetY: cmd.depthOffsetY,
    depthBias: cmd.depthBias,
    tieBreaker: cmd.tieBreaker,
  }));
}
