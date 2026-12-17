import { z } from 'zod';
import {
  AssetIdSchema,
  IsoTimestampSchema,
  NonEmptyIdSchema,
  Sha256HexSchema,
  VersionIdSchema,
} from './common.ts';

/**
 * Provenance and derivation contracts.
 * Enforces:
 * - "upload" is an origin event, not a derivation.
 * - Derived assets retain provenance back to parent and root original versions.
 * - "restore" creates a new forward version restoring earlier content; never rewrites history.
 * - "composite" references participating source asset versions.
 */

export const DerivationOperationSchema = z.enum([
  'upload',
  'layer_separation',
  'occluded_reconstruction',
  'pixel_edit',
  'recolor',
  'crop',
  'trim',
  'pad',
  'extract_region',
  'grid_normalization',
  'composite',
  'restore',
]);

export const VersionClassSchema = z.enum([
  'ORIGINAL',
  'WORKING_COPY',
  'CANDIDATE',
  'SNAPSHOT',
]);

export const CompositeSourceRefSchema = z.object({
  assetId: AssetIdSchema,
  versionId: VersionIdSchema,
});

export const VersionRelationshipsSchema = z
  .object({
    versionClass: VersionClassSchema,
    derivationOperation: DerivationOperationSchema,
    rootOriginalVersionId: VersionIdSchema,
    parentVersionId: VersionIdSchema.nullable(),
    restoredFromVersionId: VersionIdSchema.nullable().default(null),
    supersededByVersionId: VersionIdSchema.nullable().default(null),
    compositeSourceRefs: z.array(CompositeSourceRefSchema).default([]),
    sourceFileOriginalName: z.string().trim().min(1).max(255),
    sourceBlobSha256: Sha256HexSchema,
    authorId: NonEmptyIdSchema,
    createdAt: IsoTimestampSchema,
    originalityAttestation: z.boolean(),
    notes: z.string().max(2000).optional(),
  })
  .superRefine((rel, ctx) => {
    if (rel.versionClass === 'ORIGINAL' && rel.derivationOperation !== 'upload') {
      ctx.addIssue({
        code: 'custom',
        path: ['derivationOperation'],
        message: 'ORIGINAL versions must use derivationOperation "upload"',
      });
    }

    if (rel.derivationOperation === 'upload') {
      if (rel.parentVersionId !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['parentVersionId'],
          message: 'Origin "upload" event cannot have a parentVersionId',
        });
      }
      if (rel.restoredFromVersionId !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['restoredFromVersionId'],
          message: 'Origin "upload" event cannot set restoredFromVersionId',
        });
      }
    } else if (rel.derivationOperation === 'composite') {
      if (rel.compositeSourceRefs.length === 0 && rel.parentVersionId === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['compositeSourceRefs'],
          message: 'Composite derivation must reference source asset versions or a parentVersionId',
        });
      }
    } else {
      if (rel.parentVersionId === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['parentVersionId'],
          message: `Derived operation "${rel.derivationOperation}" must specify parentVersionId`,
        });
      }
    }

    if (rel.derivationOperation === 'restore' && rel.restoredFromVersionId === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['restoredFromVersionId'],
        message: 'Operation "restore" must record restoredFromVersionId',
      });
    }
  });

export const LayerSourceProvenanceSchema = z
  .object({
    rootOriginalVersionId: VersionIdSchema,
    parentVersionId: VersionIdSchema.nullable(),
    derivationOperation: DerivationOperationSchema,
    sourceBlobSha256: Sha256HexSchema,
    restoredFromVersionId: VersionIdSchema.nullable().default(null),
  })
  .superRefine((prov, ctx) => {
    if (prov.derivationOperation === 'upload' && prov.parentVersionId !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['parentVersionId'],
        message: 'Layer origin "upload" cannot have parentVersionId',
      });
    }
    if (
      prov.derivationOperation !== 'upload' &&
      prov.derivationOperation !== 'composite' &&
      prov.parentVersionId === null
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['parentVersionId'],
        message: `Layer derivation "${prov.derivationOperation}" requires parentVersionId`,
      });
    }
    if (prov.derivationOperation === 'restore' && prov.restoredFromVersionId === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['restoredFromVersionId'],
        message: 'Layer "restore" derivation requires restoredFromVersionId',
      });
    }
  });

export type DerivationOperation = z.infer<typeof DerivationOperationSchema>;
export type VersionClass = z.infer<typeof VersionClassSchema>;
export type VersionRelationships = z.infer<typeof VersionRelationshipsSchema>;
export type LayerSourceProvenance = z.infer<typeof LayerSourceProvenanceSchema>;
