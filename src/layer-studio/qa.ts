import type { QAFinding } from '../contracts/governance.ts';
import type { PixelBuffer, PixelRect } from '../pixel-editor/types.ts';
import { inspectPixelBufferAlpha } from '../pixel-editor/pixelEngine.ts';
import { resolveEffectiveZOrder } from './operations.ts';
import type {
  IntentionalCutoutDeclaration,
  IntentionalDetailDeclaration,
  LayerProjectRecord,
  LayerQAConfig,
  LayerQAReport,
  LayerQAStatus,
  StudioLayerRecord,
} from './types.ts';

/**
 * Principled, configurable Layer QA policy defaults.
 * Unlike count-only heuristics, larger numbers of undeclared isolated pixels are
 * never silently assumed to be intentional artwork—unexplained isolated pixels
 * remain visible as WARN or MANUAL_REVIEW_REQUIRED unless matched by structural
 * pixel-art geometry, explicit intentionalDetails declarations, or configured allowances.
 */
export const DEFAULT_LAYER_QA_CONFIG: LayerQAConfig = {
  strayPixelMode: 'standard',
  strayPixelWarnThreshold: 1,
  manualReviewThreshold: 4,
  maxAllowedIsolatedPixels: 0,
  antialiasedEdgeAlphaThreshold: 16,
  recognizeDitheringPattern: true,
  recognizeFoliageFringe: true,
  recognizeSparseArtwork: true,
  allowanceReason: '',
};

export interface LayerQAInput {
  project: LayerProjectRecord;
  buffersByLayerId: Record<string, PixelBuffer | null | undefined>;
  blobIntegrityBySha?: Record<string, { exists: boolean; valid: boolean }>;
  existingVersionLookup?: Record<string, boolean>;
  qaConfig?: Partial<LayerQAConfig>;
  checkedAt?: string;
}

export type IsolatedPixelCategory =
  | 'declared_intentional_detail'
  | 'antialiased_edge_feather'
  | 'sparse_artwork_motif'
  | 'dithering_pattern'
  | 'foliage_fringe'
  | 'undeclared_suspicious';

export interface ClassifiedIsolatedPixel {
  x: number;
  y: number;
  alpha: number;
  category: IsolatedPixelCategory;
}

export interface LayerStrayPixelAnalysis {
  activePixels: number;
  largestComponentSize: number;
  totalIsolatedCount: number;
  countsByCategory: Record<IsolatedPixelCategory, number>;
  undeclaredSuspicious: ClassifiedIsolatedPixel[];
  classifiedPixels: ClassifiedIsolatedPixel[];
}

export function resolveEffectiveLayerQAConfig(
  project: LayerProjectRecord,
  layer: StudioLayerRecord,
  inputOverride?: Partial<LayerQAConfig>,
): LayerQAConfig {
  return {
    ...DEFAULT_LAYER_QA_CONFIG,
    ...(project.qaConfig ?? {}),
    ...(layer.qaAllowance ?? {}),
    ...(inputOverride ?? {}),
  };
}

function cutoutAppliesToDirection(cutout: IntentionalCutoutDeclaration, dirKey: string): boolean {
  return cutout.directionKey === 'ALL' || cutout.directionKey === dirKey;
}

function detailAppliesToDirection(detail: IntentionalDetailDeclaration, dirKey: string): boolean {
  return detail.directionKey === 'ALL' || detail.directionKey === dirKey;
}

function hasLayerWideCutoutForDirection(layer: StudioLayerRecord, dirKey: string): boolean {
  return layer.provenance.intentionalCutouts.some(
    (c) => !c.rect && c.reason.trim().length > 0 && cutoutAppliesToDirection(c, dirKey),
  );
}

function pointInsideRect(x: number, y: number, rect: PixelRect): boolean {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

function isInsideLayerMaskCutout(
  layer: StudioLayerRecord,
  lx: number,
  ly: number,
  dirKey: string,
): boolean {
  if (layer.maskInfo.enabled && layer.maskInfo.mode === 'cutout_rect') {
    if (layer.maskInfo.cutoutRects.some((r) => pointInsideRect(lx, ly, r))) {
      return true;
    }
  }
  return layer.provenance.intentionalCutouts.some((c) => {
    if (c.reason.trim().length === 0 || !cutoutAppliesToDirection(c, dirKey)) {
      return false;
    }
    if (!c.rect) {
      return true;
    }
    return pointInsideRect(lx, ly, c.rect);
  });
}

function isInsideDeclaredIntentionalDetail(
  layer: StudioLayerRecord,
  lx: number,
  ly: number,
  dirKey: string,
): boolean {
  const details = layer.provenance.intentionalDetails ?? [];
  return details.some((d) => {
    if (d.reason.trim().length === 0 || !detailAppliesToDirection(d, dirKey)) {
      return false;
    }
    if (!d.rect) {
      return true;
    }
    return pointInsideRect(lx, ly, d.rect);
  });
}

function isRectWithinBounds(
  rect: { x: number; y: number; width: number; height: number },
  boundsWidth: number,
  boundsHeight: number,
): boolean {
  return (
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.width > 0 &&
    rect.height > 0 &&
    rect.x + rect.width <= boundsWidth &&
    rect.y + rect.height <= boundsHeight
  );
}

/**
 * Classifies 8-isolated visible pixels into intentional/structural pixel-art patterns vs
 * undeclared suspicious pixels using connected-component topology, explicit artist
 * declarations, alpha profile semantics, and local neighborhood structure.
 */
export function classifyIsolatedPixelsForLayer(
  buf: PixelBuffer,
  layer: StudioLayerRecord,
  dirKey: string,
  config: LayerQAConfig,
): LayerStrayPixelAnalysis {
  const width = buf.width;
  const height = buf.height;
  const total = width * height;

  const activeMask = new Uint8Array(total);
  const compIds = new Int32Array(total);
  compIds.fill(-1);

  let activePixels = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      if (buf.data[idx + 3] === 0 || isInsideLayerMaskCutout(layer, x, y, dirKey)) {
        continue;
      }
      activeMask[y * width + x] = 1;
      activePixels += 1;
    }
  }

  const compSizes: number[] = [];
  const queue = new Int32Array(total);
  const isolatedIndices: number[] = [];

  for (let start = 0; start < total; start += 1) {
    if (!activeMask[start] || compIds[start] !== -1) {
      continue;
    }
    const compId = compSizes.length;
    let qHead = 0;
    let qTail = 0;
    queue[qTail++] = start;
    compIds[start] = compId;
    let size = 0;

    while (qHead < qTail) {
      const flat = queue[qHead++];
      size += 1;
      const cx = flat % width;
      const cy = Math.floor(flat / width);

      for (let ny = Math.max(0, cy - 1); ny <= Math.min(height - 1, cy + 1); ny += 1) {
        for (let nx = Math.max(0, cx - 1); nx <= Math.min(width - 1, cx + 1); nx += 1) {
          if (nx === cx && ny === cy) continue;
          const nFlat = ny * width + nx;
          if (activeMask[nFlat] && compIds[nFlat] === -1) {
            compIds[nFlat] = compId;
            queue[qTail++] = nFlat;
          }
        }
      }
    }

    compSizes.push(size);
    if (size === 1) {
      isolatedIndices.push(start);
    }
  }

  let largestComponentSize = 0;
  for (const s of compSizes) {
    if (s > largestComponentSize) largestComponentSize = s;
  }

  const countsByCategory: Record<IsolatedPixelCategory, number> = {
    declared_intentional_detail: 0,
    antialiased_edge_feather: 0,
    sparse_artwork_motif: 0,
    dithering_pattern: 0,
    foliage_fringe: 0,
    undeclared_suspicious: 0,
  };

  if (isolatedIndices.length === 0) {
    return {
      activePixels,
      largestComponentSize,
      totalIsolatedCount: 0,
      countsByCategory,
      undeclaredSuspicious: [],
      classifiedPixels: [],
    };
  }

  const strict = config.strayPixelMode === 'strict';
  const isolatedFlag = new Uint8Array(total);
  for (const flat of isolatedIndices) {
    isolatedFlag[flat] = 1;
  }

  // Pre-detect structural dithering lattice groups (2px stepped Bayer/ordered dither chains)
  const isDitherCandidate = new Uint8Array(total);
  const ditherConfirmed = new Uint8Array(total);
  if (!strict && config.recognizeDitheringPattern) {
    for (const flat of isolatedIndices) {
      const x = flat % width;
      const y = Math.floor(flat / width);
      let gridAlignedIsolated = 0;
      let dist2ActiveTotal = 0;
      for (let ny = Math.max(0, y - 2); ny <= Math.min(height - 1, y + 2); ny += 1) {
        for (let nx = Math.max(0, x - 2); nx <= Math.min(width - 1, x + 2); nx += 1) {
          if (nx === x && ny === y) continue;
          const nFlat = ny * width + nx;
          if (!activeMask[nFlat]) continue;
          dist2ActiveTotal += 1;
          const adx = Math.abs(nx - x);
          const ady = Math.abs(ny - y);
          const is2pxGrid =
            (adx === 2 && ady === 0) ||
            (adx === 0 && ady === 2) ||
            (adx === 2 && ady === 2);
          if (is2pxGrid && isolatedFlag[nFlat]) {
            gridAlignedIsolated += 1;
          }
        }
      }
      if (gridAlignedIsolated >= 1 && dist2ActiveTotal >= 2) {
        isDitherCandidate[flat] = 1;
      }
    }

    // Group connected dither candidates via 2px lattice jumps
    const dVisited = new Uint8Array(total);
    for (const flat of isolatedIndices) {
      if (!isDitherCandidate[flat] || dVisited[flat]) continue;
      let qHead = 0;
      let qTail = 0;
      queue[qTail++] = flat;
      dVisited[flat] = 1;
      let bordersBody = false;

      while (qHead < qTail) {
        const cur = queue[qHead++];
        const cx = cur % width;
        const cy = Math.floor(cur / width);
        for (let ny = Math.max(0, cy - 2); ny <= Math.min(height - 1, cy + 2); ny += 1) {
          for (let nx = Math.max(0, cx - 2); nx <= Math.min(width - 1, cx + 2); nx += 1) {
            if (nx === cx && ny === cy) continue;
            const nFlat = ny * width + nx;
            if (!activeMask[nFlat]) continue;
            if (compSizes[compIds[nFlat]] >= 3) {
              bordersBody = true;
            }
            if (isDitherCandidate[nFlat] && !dVisited[nFlat]) {
              dVisited[nFlat] = 1;
              queue[qTail++] = nFlat;
            }
          }
        }
      }

      if (qTail >= 4 || (bordersBody && qTail >= 3)) {
        for (let i = 0; i < qTail; i += 1) {
          ditherConfirmed[queue[i]] = 1;
        }
      }
    }
  }

  // Pre-detect foliage canopy fringe (clusters of 1px leaf tips / dappled canopy gaps around >= 3px leaf masses)
  const isCanopyHuggingTip = new Uint8Array(total);
  const foliageConfirmed = new Uint8Array(total);
  if (!strict && config.recognizeFoliageFringe) {
    for (const flat of isolatedIndices) {
      if (ditherConfirmed[flat]) continue;
      const x = flat % width;
      const y = Math.floor(flat / width);
      let nearClusterPixels = 0;
      let horizLeft = false;
      let horizRight = false;
      let vertTop = false;
      let vertBottom = false;
      let qNW = false;
      let qNE = false;
      let qSW = false;
      let qSE = false;

      for (let ny = Math.max(0, y - 2); ny <= Math.min(height - 1, y + 2); ny += 1) {
        for (let nx = Math.max(0, x - 2); nx <= Math.min(width - 1, x + 2); nx += 1) {
          const nFlat = ny * width + nx;
          if (!activeMask[nFlat] || compSizes[compIds[nFlat]] < 3) continue;
          nearClusterPixels += 1;
          if (Math.abs(ny - y) <= 1) {
            if (nx < x) horizLeft = true;
            if (nx > x) horizRight = true;
          }
          if (Math.abs(nx - x) <= 1) {
            if (ny < y) vertTop = true;
            if (ny > y) vertBottom = true;
          }
          if (nx < x && ny < y) qNW = true;
          if (nx > x && ny < y) qNE = true;
          if (nx < x && ny > y) qSW = true;
          if (nx > x && ny > y) qSE = true;
        }
      }

      if (nearClusterPixels === 0) continue;
      const quadCount = (qNW ? 1 : 0) + (qNE ? 1 : 0) + (qSW ? 1 : 0) + (qSE ? 1 : 0);
      const enclosedPocket =
        nearClusterPixels >= 4 &&
        ((horizLeft && horizRight) || (vertTop && vertBottom) || quadCount >= 3);
      if (enclosedPocket) {
        foliageConfirmed[flat] = 1;
      } else {
        isCanopyHuggingTip[flat] = 1;
      }
    }

    const hasAnyCanopyTip = isolatedIndices.some((flat) => isCanopyHuggingTip[flat] === 1);
    if (hasAnyCanopyTip) {
      const multiPixelClusterCount = compSizes.filter((s) => s >= 3).length;
      const isOrganicCanopyCluster = (compId: number): boolean => {
        if (multiPixelClusterCount >= 2) return true;
        let minX = width;
        let minY = height;
        let maxX = -1;
        let maxY = -1;
        for (let i = 0; i < total; i += 1) {
          if (compIds[i] === compId) {
            const px = i % width;
            const py = Math.floor(i / width);
            if (px < minX) minX = px;
            if (px > maxX) maxX = px;
            if (py < minY) minY = py;
            if (py > maxY) maxY = py;
          }
        }
        const bboxArea = (maxX - minX + 1) * (maxY - minY + 1);
        return compSizes[compId] < bboxArea * 0.9;
      };

      // Collect perimeter pixels per >=3px cluster in one linear pass
      const perimeterByComp = new Map<number, number[]>();
      for (let py = 0; py < height; py += 1) {
        for (let px = 0; px < width; px += 1) {
          const flat = py * width + px;
          const c = compIds[flat];
          if (c === -1 || compSizes[c] < 3) continue;
          const isInterior =
            px > 0 &&
            px < width - 1 &&
            py > 0 &&
            py < height - 1 &&
            compIds[flat - 1] === c &&
            compIds[flat + 1] === c &&
            compIds[flat - width] === c &&
            compIds[flat + width] === c;
          if (!isInterior) {
            let list = perimeterByComp.get(c);
            if (!list) {
              list = [];
              perimeterByComp.set(c, list);
            }
            list.push(flat);
          }
        }
      }

      // Group organic clusters separated by dappled gaps (<= 3px) using component queue
      const canopyGroupByComp = new Int32Array(compSizes.length);
      canopyGroupByComp.fill(-1);
      let nextCanopyGroup = 0;
      const compQueue: number[] = [];

      for (let cid = 0; cid < compSizes.length; cid += 1) {
        if (compSizes[cid] < 3 || !isOrganicCanopyCluster(cid) || canopyGroupByComp[cid] !== -1) {
          continue;
        }
        const groupId = nextCanopyGroup++;
        canopyGroupByComp[cid] = groupId;
        compQueue.length = 0;
        compQueue.push(cid);

        for (let qi = 0; qi < compQueue.length; qi += 1) {
          const curCid = compQueue[qi];
          const perim = perimeterByComp.get(curCid) ?? [];
          for (const pFlat of perim) {
            const px = pFlat % width;
            const py = Math.floor(pFlat / width);
            for (let ny = Math.max(0, py - 3); ny <= Math.min(height - 1, py + 3); ny += 1) {
              for (let nx = Math.max(0, px - 3); nx <= Math.min(width - 1, px + 3); nx += 1) {
                const nc = compIds[ny * width + nx];
                if (
                  nc !== -1 &&
                  compSizes[nc] >= 3 &&
                  canopyGroupByComp[nc] === -1 &&
                  isOrganicCanopyCluster(nc)
                ) {
                  canopyGroupByComp[nc] = groupId;
                  compQueue.push(nc);
                }
              }
            }
          }
        }
      }

      const tipsByCanopyGroup = new Map<number, number[]>();
      for (const flat of isolatedIndices) {
        if (!isCanopyHuggingTip[flat]) continue;
        const x = flat % width;
        const y = Math.floor(flat / width);
        let matchedGroup = -1;
        for (let ny = Math.max(0, y - 2); ny <= Math.min(height - 1, y + 2) && matchedGroup === -1; ny += 1) {
          for (let nx = Math.max(0, x - 2); nx <= Math.min(width - 1, x + 2); nx += 1) {
            const cid = compIds[ny * width + nx];
            if (cid !== -1 && canopyGroupByComp[cid] !== -1) {
              matchedGroup = canopyGroupByComp[cid];
              break;
            }
          }
        }
        if (matchedGroup !== -1) {
          const list = tipsByCanopyGroup.get(matchedGroup) ?? [];
          list.push(flat);
          tipsByCanopyGroup.set(matchedGroup, list);
        }
      }

      for (const tipFlats of tipsByCanopyGroup.values()) {
        if (tipFlats.length >= 3) {
          for (const f of tipFlats) {
            foliageConfirmed[f] = 1;
          }
        }
      }
    }
  }

  // Sparse artwork condition: artwork consists purely of sparse dots/micro-marks with no cohesive >=3px body
  const isPureSparseArtwork =
    !strict &&
    config.recognizeSparseArtwork &&
    (largestComponentSize === 1 || (largestComponentSize <= 2 && activePixels < 12));

  const classifiedPixels: ClassifiedIsolatedPixel[] = [];
  const undeclaredSuspicious: ClassifiedIsolatedPixel[] = [];

  for (const flat of isolatedIndices) {
    const x = flat % width;
    const y = Math.floor(flat / width);
    const alpha = buf.data[flat * 4 + 3];

    let category: IsolatedPixelCategory = 'undeclared_suspicious';
    if (isInsideDeclaredIntentionalDetail(layer, x, y, dirKey)) {
      category = 'declared_intentional_detail';
    } else if (
      !strict &&
      layer.alphaProfile !== 'binary_pixel_art' &&
      alpha <= config.antialiasedEdgeAlphaThreshold
    ) {
      category = 'antialiased_edge_feather';
    } else if (ditherConfirmed[flat]) {
      category = 'dithering_pattern';
    } else if (foliageConfirmed[flat]) {
      category = 'foliage_fringe';
    } else if (isPureSparseArtwork) {
      category = 'sparse_artwork_motif';
    }

    const entry: ClassifiedIsolatedPixel = { x, y, alpha, category };
    classifiedPixels.push(entry);
    countsByCategory[category] += 1;
    if (category === 'undeclared_suspicious') {
      undeclaredSuspicious.push(entry);
    }
  }

  return {
    activePixels,
    largestComponentSize,
    totalIsolatedCount: isolatedIndices.length,
    countsByCategory,
    undeclaredSuspicious,
    classifiedPixels,
  };
}

/**
 * Technical Layer QA validator.
 * Explicitly:
 * - Supports arbitrary layer counts, mixed layer dimensions, and intentional cutouts/details.
 * - Never assumes large isolated pixel counts are automatically intentional.
 * - Does not penalize pure sparse artwork, structural dithering, foliage fringe, or sub-threshold AA feathering.
 * - Keeps technical validation strictly separate from editorial approval.
 */
export function evaluateLayerProjectQA(input: LayerQAInput): LayerQAReport {
  const { project, buffersByLayerId, blobIntegrityBySha, existingVersionLookup, qaConfig } = input;
  const findings: QAFinding[] = [];
  const dirKey = project.activeDirectionKey || 'NONE';

  if (project.layers.length === 0) {
    findings.push({
      code: 'LAYER_PROJECT_EMPTY',
      domain: 'layer_structure',
      severity: 'WARN',
      message: 'Project contains zero layers; add or extract at least one layer before saving.',
    });
  }

  // 1. Duplicate or conflicting layer identities
  const seenLayerIds = new Set<string>();
  for (const layer of project.layers) {
    if (seenLayerIds.has(layer.layerId)) {
      findings.push({
        code: 'DUPLICATE_LAYER_ID',
        domain: 'layer_identity',
        severity: 'FAIL',
        layerId: layer.layerId,
        message: `Duplicate layer identity "${layer.layerId}" found in project.`,
      });
    }
    seenLayerIds.add(layer.layerId);
  }

  // 2. Z-order & direction-specific ordering collisions per declared direction
  const directionsToCheck = new Set<string>(['NONE', dirKey, ...project.declaredDirections]);
  for (const dKey of directionsToCheck) {
    const visibleByZ = new Map<number, string[]>();
    for (const layer of project.layers) {
      if (!layer.visible) continue;
      const z = resolveEffectiveZOrder(layer, dKey);
      const list = visibleByZ.get(z) ?? [];
      list.push(layer.name);
      visibleByZ.set(z, list);
    }
    for (const [z, names] of visibleByZ.entries()) {
      if (names.length > 1) {
        findings.push({
          code: 'DIRECTIONAL_Z_ORDER_COLLISION',
          domain: 'z_order',
          severity: 'WARN',
          directionKey: dKey,
          message: `Direction "${dKey}" has ${names.length} visible layers sharing Z-order ${z} (${names.join(', ')}).`,
        });
      }
    }
  }

  // Check directional overrides reference declared directions cleanly (once per layer/override)
  for (const layer of project.layers) {
    for (const overrideDir of Object.keys(layer.directionalZOverrides)) {
      if (overrideDir !== 'NONE' && !project.declaredDirections.includes(overrideDir)) {
        findings.push({
          code: 'UNDECLARED_DIRECTION_OVERRIDE',
          domain: 'z_order',
          severity: 'WARN',
          layerId: layer.layerId,
          directionKey: overrideDir,
          message: `Layer "${layer.name}" defines directional Z-order for "${overrideDir}" which is not listed in project directions.`,
        });
      }
    }
  }

  // 3. Per-layer dimensions, alpha integrity, stray-pixel analysis, bounds, blob integrity & provenance
  for (const layer of project.layers) {
    const buf = buffersByLayerId[layer.layerId] ?? null;
    const effectiveConfig = resolveEffectiveLayerQAConfig(project, layer, qaConfig);
    const intentionalDetails = layer.provenance.intentionalDetails ?? [];

    if (layer.pixelDimensions.width <= 0 || layer.pixelDimensions.height <= 0) {
      findings.push({
        code: 'INVALID_LAYER_DIMENSIONS',
        domain: 'dimensions',
        severity: 'FAIL',
        layerId: layer.layerId,
        message: `Layer "${layer.name}" has invalid pixel dimensions ${layer.pixelDimensions.width}x${layer.pixelDimensions.height}.`,
      });
    }

    // Validate cutout, detail, & reconstruction metadata declarations regardless of pixel buffer
    for (const cutout of layer.provenance.intentionalCutouts) {
      if (cutout.reason.trim().length === 0) {
        findings.push({
          code: 'INTENTIONAL_CUTOUT_REASON_MISSING',
          domain: 'cutouts',
          severity: 'FAIL',
          layerId: layer.layerId,
          directionKey: cutout.directionKey === 'ALL' ? undefined : cutout.directionKey,
          message: `Layer "${layer.name}" declares an intentional cutout (${cutout.cutoutId}) with an empty reason.`,
        });
      }
      if (
        cutout.directionKey !== 'ALL' &&
        cutout.directionKey !== 'NONE' &&
        !project.declaredDirections.includes(cutout.directionKey)
      ) {
        findings.push({
          code: 'UNDECLARED_CUTOUT_DIRECTION',
          domain: 'cutouts',
          severity: 'WARN',
          layerId: layer.layerId,
          directionKey: cutout.directionKey,
          message: `Intentional cutout on layer "${layer.name}" references undeclared direction "${cutout.directionKey}".`,
        });
      }
      if (
        cutout.rect &&
        layer.pixelDimensions.width > 0 &&
        layer.pixelDimensions.height > 0 &&
        !isRectWithinBounds(
          cutout.rect,
          layer.pixelDimensions.width,
          layer.pixelDimensions.height,
        )
      ) {
        findings.push({
          code: 'CUTOUT_REGION_OUT_OF_BOUNDS',
          domain: 'cutouts',
          severity: 'WARN',
          layerId: layer.layerId,
          directionKey: cutout.directionKey === 'ALL' ? undefined : cutout.directionKey,
          message: `Intentional cutout "${cutout.reason || cutout.cutoutId}" on layer "${layer.name}" exceeds layer bounds ${layer.pixelDimensions.width}x${layer.pixelDimensions.height}.`,
        });
      }
    }

    for (const detail of intentionalDetails) {
      if (detail.reason.trim().length === 0) {
        findings.push({
          code: 'INTENTIONAL_DETAIL_REASON_MISSING',
          domain: 'pixel_hygiene',
          severity: 'FAIL',
          layerId: layer.layerId,
          directionKey: detail.directionKey === 'ALL' ? undefined : detail.directionKey,
          message: `Layer "${layer.name}" declares an intentional detail (${detail.detailId}) with an empty reason.`,
        });
      }
      if (
        detail.directionKey !== 'ALL' &&
        detail.directionKey !== 'NONE' &&
        !project.declaredDirections.includes(detail.directionKey)
      ) {
        findings.push({
          code: 'UNDECLARED_DETAIL_DIRECTION',
          domain: 'pixel_hygiene',
          severity: 'WARN',
          layerId: layer.layerId,
          directionKey: detail.directionKey,
          message: `Intentional detail on layer "${layer.name}" references undeclared direction "${detail.directionKey}".`,
        });
      }
      if (
        detail.rect &&
        layer.pixelDimensions.width > 0 &&
        layer.pixelDimensions.height > 0 &&
        !isRectWithinBounds(
          detail.rect,
          layer.pixelDimensions.width,
          layer.pixelDimensions.height,
        )
      ) {
        findings.push({
          code: 'INTENTIONAL_DETAIL_REGION_OUT_OF_BOUNDS',
          domain: 'pixel_hygiene',
          severity: 'WARN',
          layerId: layer.layerId,
          directionKey: detail.directionKey === 'ALL' ? undefined : detail.directionKey,
          message: `Intentional detail "${detail.reason || detail.detailId}" on layer "${layer.name}" exceeds layer bounds ${layer.pixelDimensions.width}x${layer.pixelDimensions.height}.`,
        });
      }
    }

    for (const region of layer.provenance.reconstructedRegions) {
      if (region.directionKey !== 'NONE' && !project.declaredDirections.includes(region.directionKey)) {
        findings.push({
          code: 'UNDECLARED_RECONSTRUCTION_DIRECTION',
          domain: 'reconstruction',
          severity: 'WARN',
          layerId: layer.layerId,
          directionKey: region.directionKey,
          message: `Reconstructed region "${region.label}" on layer "${layer.name}" references undeclared direction "${region.directionKey}".`,
        });
      }
      if (
        layer.pixelDimensions.width > 0 &&
        layer.pixelDimensions.height > 0 &&
        !isRectWithinBounds(
          region.rect,
          layer.pixelDimensions.width,
          layer.pixelDimensions.height,
        )
      ) {
        findings.push({
          code: 'RECONSTRUCTED_REGION_OUT_OF_BOUNDS',
          domain: 'reconstruction',
          severity: 'WARN',
          layerId: layer.layerId,
          directionKey: region.directionKey,
          message: `Reconstructed region "${region.label}" (${region.rect.x},${region.rect.y} ${region.rect.width}x${region.rect.height}) on layer "${layer.name}" extends outside layer bounds ${layer.pixelDimensions.width}x${layer.pixelDimensions.height}.`,
        });
      }
    }

    if (buf) {
      if (buf.width !== layer.pixelDimensions.width || buf.height !== layer.pixelDimensions.height) {
        findings.push({
          code: 'LAYER_BUFFER_DIMENSION_MISMATCH',
          domain: 'dimensions',
          severity: 'FAIL',
          layerId: layer.layerId,
          message: `Layer "${layer.name}" buffer (${buf.width}x${buf.height}) disagrees with metadata (${layer.pixelDimensions.width}x${layer.pixelDimensions.height}).`,
        });
      }

      const alphaSummary = inspectPixelBufferAlpha(buf, layer.alphaProfile);
      if (layer.alphaProfile === 'binary_pixel_art' && alphaSummary.hasSemiTransparency) {
        findings.push({
          code: 'ALPHA_PROFILE_SEMI_TRANSPARENCY',
          domain: 'alpha_integrity',
          severity: 'WARN',
          layerId: layer.layerId,
          message: `Layer "${layer.name}" is marked binary_pixel_art but contains ${alphaSummary.semiTransparentPixels} semi-transparent pixels.`,
        });
      }

      // Check non-transparent pixels placed outside declared canvas bounds
      let outOfCanvasPixels = 0;
      for (let ly = 0; ly < buf.height; ly += 1) {
        for (let lx = 0; lx < buf.width; lx += 1) {
          const idx = (ly * buf.width + lx) * 4;
          if (buf.data[idx + 3] === 0 || isInsideLayerMaskCutout(layer, lx, ly, dirKey)) {
            continue;
          }
          const cx = layer.position.x + lx;
          const cy = layer.position.y + ly;
          if (
            cx < 0 ||
            cy < 0 ||
            cx >= project.canvasDimensions.width ||
            cy >= project.canvasDimensions.height
          ) {
            outOfCanvasPixels += 1;
          }
        }
      }

      if (outOfCanvasPixels > 0) {
        findings.push({
          code: 'PIXELS_OUTSIDE_CANVAS_BOUNDS',
          domain: 'canvas_alignment',
          severity: 'WARN',
          layerId: layer.layerId,
          message: `Layer "${layer.name}" has ${outOfCanvasPixels} visible pixel(s) extending outside the ${project.canvasDimensions.width}x${project.canvasDimensions.height} composition canvas.`,
        });
      }

      // Principled stray-pixel & intentional-detail evaluation
      const strayAnalysis = classifyIsolatedPixelsForLayer(buf, layer, dirKey, effectiveConfig);
      const undeclaredCount = strayAnalysis.undeclaredSuspicious.length;

      if (strayAnalysis.countsByCategory.declared_intentional_detail > 0) {
        findings.push({
          code: 'INTENTIONAL_DETAIL_VERIFIED',
          domain: 'pixel_hygiene',
          severity: 'PASS',
          layerId: layer.layerId,
          directionKey: dirKey === 'NONE' ? undefined : dirKey,
          message: `Layer "${layer.name}" has ${strayAnalysis.countsByCategory.declared_intentional_detail} isolated pixel(s) covered by explicit intentional-detail declaration(s).`,
        });
      }

      if (undeclaredCount > 0) {
        if (effectiveConfig.strayPixelMode === 'ignore_stray') {
          findings.push({
            code: 'CONFIGURED_QA_ALLOWANCE_APPLIED',
            domain: 'pixel_hygiene',
            severity: 'PASS',
            layerId: layer.layerId,
            message: `Configured QA mode "ignore_stray" allowed ${undeclaredCount} undeclared isolated pixel(s) on layer "${layer.name}"${effectiveConfig.allowanceReason ? ` (${effectiveConfig.allowanceReason})` : ''}.`,
            details: {
              undeclaredCount,
              countsByCategory: strayAnalysis.countsByCategory,
            },
          });
        } else if (
          effectiveConfig.maxAllowedIsolatedPixels > 0 &&
          undeclaredCount <= effectiveConfig.maxAllowedIsolatedPixels
        ) {
          findings.push({
            code: 'CONFIGURED_QA_ALLOWANCE_APPLIED',
            domain: 'pixel_hygiene',
            severity: 'PASS',
            layerId: layer.layerId,
            message: `Configured QA allowance (max ${effectiveConfig.maxAllowedIsolatedPixels}) accepted ${undeclaredCount} isolated pixel(s) on layer "${layer.name}"${effectiveConfig.allowanceReason ? ` (${effectiveConfig.allowanceReason})` : ''}.`,
            details: {
              undeclaredCount,
              maxAllowedIsolatedPixels: effectiveConfig.maxAllowedIsolatedPixels,
            },
          });
        } else if (undeclaredCount >= effectiveConfig.strayPixelWarnThreshold) {
          const requiresManualReview =
            effectiveConfig.manualReviewThreshold !== null &&
            undeclaredCount >= effectiveConfig.manualReviewThreshold;
          findings.push({
            code: 'STRAY_ISOLATED_PIXELS',
            domain: 'pixel_hygiene',
            severity: requiresManualReview ? 'MANUAL_REVIEW_REQUIRED' : 'WARN',
            layerId: layer.layerId,
            message: requiresManualReview
              ? `Layer "${layer.name}" contains ${undeclaredCount} undeclared isolated pixel(s) with no matching dithering/foliage/sparse pattern or intentional-detail declaration; manual artistic review or explicit declaration required.`
              : `Layer "${layer.name}" contains ${undeclaredCount} undeclared isolated single-pixel fragment(s); clean up stray pixels or declare intentional detail.`,
            details: {
              undeclaredCount,
              totalIsolatedCount: strayAnalysis.totalIsolatedCount,
              countsByCategory: strayAnalysis.countsByCategory,
              sampleCoordinates: strayAnalysis.undeclaredSuspicious
                .slice(0, 8)
                .map((p) => ({ x: p.x, y: p.y, alpha: p.alpha })),
            },
          });
        }
      }

      // Check reconstructed region coverage for regions relevant to activeDirectionKey (or NONE)
      const layerWideCutout = hasLayerWideCutoutForDirection(layer, dirKey);
      for (const region of layer.provenance.reconstructedRegions) {
        const appliesToCurrentDirection =
          region.directionKey === 'NONE' ||
          dirKey === 'NONE' ||
          region.directionKey === dirKey;
        if (!appliesToCurrentDirection) {
          continue;
        }

        let coveredInRegion = 0;
        let cutoutInRegion = layerWideCutout ? 1 : 0;
        const rxEnd = Math.min(buf.width, region.rect.x + region.rect.width);
        const ryEnd = Math.min(buf.height, region.rect.y + region.rect.height);
        for (let y = Math.max(0, region.rect.y); y < ryEnd; y += 1) {
          for (let x = Math.max(0, region.rect.x); x < rxEnd; x += 1) {
            if (isInsideLayerMaskCutout(layer, x, y, dirKey)) {
              cutoutInRegion += 1;
            } else if (buf.data[(y * buf.width + x) * 4 + 3] > 0) {
              coveredInRegion += 1;
            }
          }
        }
        if (coveredInRegion === 0 && cutoutInRegion === 0) {
          findings.push({
            code: 'RECONSTRUCTED_REGION_UNFILLED',
            domain: 'reconstruction',
            severity: 'WARN',
            layerId: layer.layerId,
            directionKey: region.directionKey,
            message: `Reconstructed region "${region.label}" on layer "${layer.name}" currently has 0 painted pixels and no intentional cutout declaration.`,
          });
        }
      }
    } else if (layer.workingBlobSha256) {
      findings.push({
        code: 'LAYER_BUFFER_UNLOADED',
        domain: 'blob_integrity',
        severity: 'WARN',
        layerId: layer.layerId,
        message: `Pixel buffer for layer "${layer.name}" could not be decoded for pixel inspection.`,
      });
    }

    // Check blob integrity when verified server-side
    if (blobIntegrityBySha) {
      const shasToCheck = [
        layer.workingBlobSha256,
        layer.provenance.sourceBlobSha256,
      ].filter((v): v is string => Boolean(v));
      for (const sha of new Set(shasToCheck)) {
        const status = blobIntegrityBySha[sha];
        if (!status || !status.exists || !status.valid) {
          findings.push({
            code: 'LAYER_BLOB_INTEGRITY_FAILED',
            domain: 'blob_integrity',
            severity: 'FAIL',
            layerId: layer.layerId,
            message: `Layer "${layer.name}" references missing or SHA-256 corrupted blob "${sha}".`,
          });
        }
      }
    }

    // Check source references & provenance completeness
    if (layer.provenance.derivationOperation === 'extract_region' && !layer.provenance.sourceRegion) {
      findings.push({
        code: 'MISSING_SOURCE_REGION_COORDS',
        domain: 'provenance',
        severity: 'FAIL',
        layerId: layer.layerId,
        message: `Extracted layer "${layer.name}" is missing sourceRegion coordinates.`,
      });
    }

    if (
      (layer.provenance.derivationOperation === 'layer_separation' ||
        layer.provenance.derivationOperation === 'extract_region' ||
        layer.provenance.derivationOperation === 'occluded_reconstruction') &&
      (!layer.provenance.sourceAssetId || !layer.provenance.sourceVersionId)
    ) {
      findings.push({
        code: 'INCOMPLETE_SOURCE_PROVENANCE',
        domain: 'provenance',
        severity: 'FAIL',
        layerId: layer.layerId,
        message: `Derived layer "${layer.name}" (${layer.provenance.derivationOperation}) must record both sourceAssetId and sourceVersionId.`,
      });
    }

    if (
      existingVersionLookup &&
      layer.provenance.sourceAssetId &&
      layer.provenance.sourceVersionId
    ) {
      const key = `${layer.provenance.sourceAssetId}:${layer.provenance.sourceVersionId}`;
      if (!existingVersionLookup[key]) {
        findings.push({
          code: 'MISSING_REFERENCED_SOURCE_VERSION',
          domain: 'provenance',
          severity: 'FAIL',
          layerId: layer.layerId,
          message: `Layer "${layer.name}" references non-existent source version "${key}".`,
        });
      }
    }

    // Check reconstruction workflow status & intentional cutouts
    if (layer.reconstructionStatus === 'pending' || layer.reconstructionStatus === 'in_progress') {
      findings.push({
        code: 'RECONSTRUCTION_INCOMPLETE',
        domain: 'reconstruction',
        severity: 'MANUAL_REVIEW_REQUIRED',
        layerId: layer.layerId,
        message: `Layer "${layer.name}" has reconstruction status "${layer.reconstructionStatus}" and requires completion/review.`,
      });
    }

    if (
      layer.reconstructionStatus === 'reconstructed' &&
      layer.provenance.reconstructedRegions.length === 0
    ) {
      findings.push({
        code: 'RECONSTRUCTION_METADATA_MISSING',
        domain: 'reconstruction',
        severity: 'MANUAL_REVIEW_REQUIRED',
        layerId: layer.layerId,
        message: `Layer "${layer.name}" is marked "reconstructed" without declared reconstructed region coordinates.`,
      });
    }

    const validCutouts = layer.provenance.intentionalCutouts.filter(
      (c) => c.reason.trim().length > 0,
    );
    const activeValidCutouts = validCutouts.filter((c) => cutoutAppliesToDirection(c, dirKey));

    if (layer.reconstructionStatus === 'intentional_cutout' && validCutouts.length === 0) {
      findings.push({
        code: 'INTENTIONAL_CUTOUT_REASON_MISSING',
        domain: 'cutouts',
        severity: 'FAIL',
        layerId: layer.layerId,
        message: `Layer "${layer.name}" is marked "intentional_cutout" without a cutout declaration and non-empty reason.`,
      });
    }

    if (activeValidCutouts.length > 0) {
      findings.push({
        code: 'INTENTIONAL_CUTOUT_VERIFIED',
        domain: 'cutouts',
        severity: 'PASS',
        layerId: layer.layerId,
        directionKey: dirKey === 'NONE' ? undefined : dirKey,
        message: `Layer "${layer.name}" declares ${activeValidCutouts.length} intentional cutout(s) active for direction "${dirKey}"; transparency inside declared cutouts is permitted.`,
      });
    }
  }

  let passCount = 0;
  let warnCount = 0;
  let failCount = 0;
  let manualReviewCount = 0;

  for (const f of findings) {
    if (f.severity === 'PASS') passCount += 1;
    else if (f.severity === 'WARN') warnCount += 1;
    else if (f.severity === 'FAIL') failCount += 1;
    else if (f.severity === 'MANUAL_REVIEW_REQUIRED') manualReviewCount += 1;
  }

  let overallStatus: LayerQAStatus = 'PASS';
  if (failCount > 0) overallStatus = 'FAIL';
  else if (manualReviewCount > 0) overallStatus = 'MANUAL_REVIEW_REQUIRED';
  else if (warnCount > 0) overallStatus = 'WARN';

  if (findings.length === 0 && project.layers.length > 0) {
    findings.push({
      code: 'LAYER_QA_ALL_CHECKS_PASSED',
      domain: 'layer_integrity',
      severity: 'PASS',
      message: `All ${project.layers.length} layer(s) passed dimension, alpha, pixel-hygiene, Z-order, alignment, and provenance validation.`,
    });
    passCount = 1;
  }

  return {
    overallStatus,
    checkedAt: input.checkedAt ?? new Date().toISOString(),
    validatorVersion: 'layer-qa-1.2.0',
    activeDirectionKey: dirKey,
    findings,
    summary: {
      layerCount: project.layers.length,
      passCount,
      warnCount,
      failCount,
      manualReviewCount,
    },
    technicalOnlyNote:
      'Technical validation only; editorial approval must be decided independently by an authorized reviewer.',
  };
}
