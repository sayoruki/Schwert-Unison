import {
  type DepthAnchor,
  DepthAnchorSchema,
  type ElevationMetadata,
  ElevationMetadataSchema,
  type GroundAnchor,
  GroundAnchorSchema,
  type OverlapFadeBehavior,
  OverlapFadeBehaviorSchema,
  type RenderBand,
  RenderBandSchema,
  type SpatialCollisionShape,
  SpatialCollisionShapeSchema,
} from './types.ts';

export interface SpatialValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  field: string;
  message: string;
}

export interface SpatialValidationResult {
  valid: boolean;
  errors: SpatialValidationIssue[];
  warnings: SpatialValidationIssue[];
}

export function validateCollisionShape(
  shape: unknown,
  options?: {
    visualDimensions?: { width: number; height: number } | null;
    visualHeight?: number | null;
    fieldPrefix?: string;
  },
): SpatialValidationResult {
  const prefix = options?.fieldPrefix ?? 'collisionShape';
  const errors: SpatialValidationIssue[] = [];
  const warnings: SpatialValidationIssue[] = [];

  const parsed = SpatialCollisionShapeSchema.safeParse(shape);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        severity: 'error',
        code: 'INVALID_COLLISION_SHAPE',
        field: `${prefix}${issue.path.length > 0 ? `.${issue.path.join('.')}` : ''}`,
        message: issue.message,
      });
    }
    return { valid: false, errors, warnings };
  }

  const validShape: SpatialCollisionShape = parsed.data;
  if (validShape.shape === 'rect') {
    if (options?.visualDimensions) {
      const { width, height } = options.visualDimensions;
      if (validShape.width > width * 4 || validShape.height > height * 4) {
        warnings.push({
          severity: 'warning',
          code: 'COLLISION_EXCEEDS_VISUAL_BOUNDS',
          field: prefix,
          message: `Collision rect (${validShape.width}x${validShape.height}) is disproportionately larger than visual dimensions (${width}x${height}).`,
        });
      }
    }
    if (
      typeof options?.visualHeight === 'number' &&
      options.visualHeight >= 48 &&
      validShape.height >= options.visualHeight * 0.9
    ) {
      warnings.push({
        severity: 'warning',
        code: 'COLLISION_COVERS_FULL_TALL_SPRITE',
        field: prefix,
        message: `Tall object collision height (${validShape.height}px) covers nearly the entire visual height (${options.visualHeight}px); verify trunk/base footprint vs overhead canopy.`,
      });
    }
  } else if (validShape.shape === 'circle' && options?.visualDimensions) {
    const maxDim = Math.max(options.visualDimensions.width, options.visualDimensions.height);
    if (validShape.radius * 2 > maxDim * 4) {
      warnings.push({
        severity: 'warning',
        code: 'COLLISION_EXCEEDS_VISUAL_BOUNDS',
        field: prefix,
        message: `Collision circle diameter (${validShape.radius * 2}px) is disproportionately larger than visual size (${maxDim}px).`,
      });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export function validateGroundAnchor(
  anchor: unknown,
  options?: {
    visualDimensions?: { width: number; height: number } | null;
    fieldPrefix?: string;
  },
): SpatialValidationResult {
  const prefix = options?.fieldPrefix ?? 'groundAnchor';
  const errors: SpatialValidationIssue[] = [];
  const warnings: SpatialValidationIssue[] = [];

  const parsed = GroundAnchorSchema.safeParse(anchor);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        severity: 'error',
        code: 'INVALID_GROUND_ANCHOR',
        field: `${prefix}${issue.path.length > 0 ? `.${issue.path.join('.')}` : ''}`,
        message: issue.message,
      });
    }
    return { valid: false, errors, warnings };
  }

  const g: GroundAnchor = parsed.data;
  if (options?.visualDimensions) {
    const { width, height } = options.visualDimensions;
    if (g.x < -width || g.x > width * 2 || g.y < -height || g.y > height * 2) {
      warnings.push({
        severity: 'warning',
        code: 'GROUND_ANCHOR_OUTSIDE_VISUAL_REGION',
        field: prefix,
        message: `Ground anchor (${g.x}, ${g.y}) sits far outside visual bounds (${width}x${height}).`,
      });
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function validateDepthAnchor(
  anchor: unknown,
  fieldPrefix = 'depthAnchor',
): SpatialValidationResult {
  const errors: SpatialValidationIssue[] = [];
  const warnings: SpatialValidationIssue[] = [];

  const parsed = DepthAnchorSchema.safeParse(anchor);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        severity: 'error',
        code: 'INVALID_DEPTH_ANCHOR',
        field: `${fieldPrefix}${issue.path.length > 0 ? `.${issue.path.join('.')}` : ''}`,
        message: issue.message,
      });
    }
    return { valid: false, errors, warnings };
  }

  const d: DepthAnchor = parsed.data;
  if (Math.abs(d.offsetY) > 4096 || Math.abs(d.depthBias) > 10_000) {
    warnings.push({
      severity: 'warning',
      code: 'EXTREME_DEPTH_ANCHOR',
      field: fieldPrefix,
      message: 'Depth anchor offset or bias has an unusually large magnitude.',
    });
  }

  return { valid: true, errors, warnings };
}

export function validateElevationMetadata(
  elevation: unknown,
  fieldPrefix = 'elevation',
): SpatialValidationResult {
  const errors: SpatialValidationIssue[] = [];
  const warnings: SpatialValidationIssue[] = [];

  const parsed = ElevationMetadataSchema.safeParse(elevation);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        severity: 'error',
        code: 'INVALID_ELEVATION_METADATA',
        field: `${fieldPrefix}${issue.path.length > 0 ? `.${issue.path.join('.')}` : ''}`,
        message: issue.message,
      });
    }
    return { valid: false, errors, warnings };
  }

  const ev: ElevationMetadata = parsed.data;
  if (ev.elevationTier > 0 && ev.elevationPx < 0) {
    warnings.push({
      severity: 'warning',
      code: 'ELEVATION_SIGN_MISMATCH',
      field: fieldPrefix,
      message: 'Positive elevationTier paired with negative elevationPx.',
    });
  }
  if (ev.elevationTier < 0 && ev.elevationPx > 0) {
    warnings.push({
      severity: 'warning',
      code: 'ELEVATION_SIGN_MISMATCH',
      field: fieldPrefix,
      message: 'Negative elevationTier paired with positive elevationPx.',
    });
  }

  return { valid: true, errors, warnings };
}

export function validateOverlapFadeBehavior(
  behavior: unknown,
  fieldPrefix = 'overlapBehavior',
): SpatialValidationResult {
  const errors: SpatialValidationIssue[] = [];
  const warnings: SpatialValidationIssue[] = [];

  const parsed = OverlapFadeBehaviorSchema.safeParse(behavior);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        severity: 'error',
        code: 'INVALID_OVERLAP_BEHAVIOR',
        field: `${fieldPrefix}${issue.path.length > 0 ? `.${issue.path.join('.')}` : ''}`,
        message: issue.message,
      });
    }
    return { valid: false, errors, warnings };
  }

  const ob: OverlapFadeBehavior = parsed.data;
  if (ob.fadeOnActorOverlap && ob.fadedOpacity === 1) {
    warnings.push({
      severity: 'warning',
      code: 'OVERLAP_FADE_OPACITY_NOOP',
      field: `${fieldPrefix}.fadedOpacity`,
      message: 'fadeOnActorOverlap is enabled with fadedOpacity=1 (no visual fade will occur).',
    });
  }

  return { valid: true, errors, warnings };
}

export function validateSpatialObjectMetadata(input: {
  groundAnchor: unknown;
  depthAnchor?: unknown;
  collisionShape: unknown;
  elevation: unknown;
  renderBand: unknown;
  overlapBehavior?: unknown;
  visualDimensions?: { width: number; height: number } | null;
  visualHeight?: number | null;
}): SpatialValidationResult {
  const errors: SpatialValidationIssue[] = [];
  const warnings: SpatialValidationIssue[] = [];

  const bandParse = RenderBandSchema.safeParse(input.renderBand);
  if (!bandParse.success) {
    errors.push({
      severity: 'error',
      code: 'INVALID_RENDER_BAND',
      field: 'renderBand',
      message: bandParse.error.issues[0]?.message ?? 'Invalid render band',
    });
  }

  const results: SpatialValidationResult[] = [
    validateGroundAnchor(input.groundAnchor, { visualDimensions: input.visualDimensions }),
    validateCollisionShape(input.collisionShape, {
      visualDimensions: input.visualDimensions,
      visualHeight: input.visualHeight,
    }),
    validateElevationMetadata(input.elevation),
  ];

  if (input.depthAnchor !== undefined) {
    results.push(validateDepthAnchor(input.depthAnchor));
  }
  if (input.overlapBehavior !== undefined) {
    results.push(validateOverlapFadeBehavior(input.overlapBehavior));
  }

  for (const r of results) {
    errors.push(...r.errors);
    warnings.push(...r.warnings);
  }

  if (bandParse.success) {
    const band: RenderBand = bandParse.data;
    const colParse = SpatialCollisionShapeSchema.safeParse(input.collisionShape);
    if (
      band === 'overhead_canopy' &&
      colParse.success &&
      colParse.data.shape !== 'none'
    ) {
      warnings.push({
        severity: 'warning',
        code: 'OVERHEAD_PART_HAS_COLLISION',
        field: 'collisionShape',
        message:
          'Overhead canopy/roof render band normally uses shape="none" so actors can walk behind or underneath it.',
      });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
