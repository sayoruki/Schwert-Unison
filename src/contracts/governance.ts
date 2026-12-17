import { z } from 'zod';
import {
  AlphaProfileSchema,
  AssetIdSchema,
  ExportModeSchema,
  IsoTimestampSchema,
  NonEmptyIdSchema,
  PackageIdSchema,
  RuntimeTargetIdSchema,
  SemverSchema,
  VersionIdSchema,
} from './common.ts';

/**
 * Independent governance, validation, compatibility, and export verification records.
 * Strictly separates:
 * 1. TechnicalValidationRecord (advisory vs authoritative QA; does NOT grant approval)
 * 2. EditorialApprovalRecord (human decision tied to immutable versionId; does NOT establish compatibility)
 * 3. RuntimeCompatibilityRecord (per targetId + contractVersion; requires verification evidence)
 * 4. AssetExportVerificationRecord (per versionId + targetId; contributes to asset RUNTIME_READY)
 * 5. PackageExportVerificationRecord (per packageId + targetId; contributes to PACKAGE_RUNTIME_READY)
 */

export const QAFindingSeveritySchema = z.enum(['PASS', 'WARN', 'FAIL', 'MANUAL_REVIEW_REQUIRED']);

export const QAFindingSchema = z.object({
  code: NonEmptyIdSchema,
  domain: NonEmptyIdSchema,
  severity: QAFindingSeveritySchema,
  message: z.string().min(1).max(1000),
  directionKey: z.string().optional(),
  layerId: z.string().optional(),
  frameIndex: z.number().int().nonnegative().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const ReconstructionQAPolicySchema = z.object({
  alphaProfile: AlphaProfileSchema,
  holeErrorThresholdPx: z.number().int().nonnegative().default(4),
  holeWarningThresholdPx: z.number().int().nonnegative().default(1),
  strayPixelWarnThreshold: z.number().int().nonnegative().default(1),
  diffMatchMode: z.enum(['exact_0px', 'tolerance']).default('exact_0px'),
  maxChannelDeltaTolerance: z.number().int().min(0).max(255).default(0),
});

export const SourceToAssemblyDiffReportSchema = z.object({
  mode: z.enum(['exact_0px', 'tolerance']),
  comparedDirections: z.array(NonEmptyIdSchema),
  mismatchedPixelCount: z.number().int().nonnegative(),
  maxChannelDelta: z.number().int().min(0).max(255),
  passed: z.boolean(),
});

export const AssetTechnicalReportSchema = z.object({
  advisory: z.boolean().default(false),
  policy: ReconstructionQAPolicySchema.optional(),
  sourceToAssemblyDiff: SourceToAssemblyDiffReportSchema.optional(),
  findings: z.array(QAFindingSchema).default([]),
  summary: z.string().max(1000).optional(),
});

export const AnimationQAReportSchema = z.object({
  advisory: z.boolean().default(false),
  checkedDomains: z.array(NonEmptyIdSchema).default([]),
  findings: z.array(QAFindingSchema).default([]),
  passed: z.boolean(),
});

export const TechnicalValidationRecordSchema = z.object({
  status: z.enum(['PENDING', 'PASSED', 'FAILED']),
  assetTechnicalReport: AssetTechnicalReportSchema.nullable(),
  animationQAReport: AnimationQAReportSchema.nullable(),
  validatorVersion: NonEmptyIdSchema,
  validatedAt: IsoTimestampSchema.nullable(),
  evidence: z.record(z.string(), z.unknown()).default({}),
});

export const EditorialDecisionEventSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT', 'REVOKE']),
  reviewerId: NonEmptyIdSchema,
  decidedAt: IsoTimestampSchema,
  policyVersion: NonEmptyIdSchema,
  notes: z.string().max(2000).optional(),
});

export const EditorialApprovalRecordSchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'REVOKED']),
  versionId: VersionIdSchema,
  reviewerId: NonEmptyIdSchema.nullable(),
  decidedAt: IsoTimestampSchema.nullable(),
  policyVersion: NonEmptyIdSchema.nullable(),
  notes: z.string().max(2000).optional(),
  decisionHistory: z.array(EditorialDecisionEventSchema).default([]),
});

export const RuntimeCompatibilityRecordSchema = z.object({
  targetId: RuntimeTargetIdSchema,
  contractVersion: SemverSchema,
  status: z.enum(['UNVERIFIED', 'COMPATIBLE', 'INCOMPATIBLE']),
  worldScaleCalibrationRequired: z.boolean().default(false),
  checkedAt: IsoTimestampSchema.nullable(),
  verifierIdOrTool: NonEmptyIdSchema.nullable(),
  evidence: z.record(z.string(), z.unknown()).default({}),
});

export const AssetExportVerificationRecordSchema = z.object({
  verificationId: NonEmptyIdSchema,
  assetId: AssetIdSchema,
  versionId: VersionIdSchema,
  targetId: RuntimeTargetIdSchema,
  contractVersion: SemverSchema,
  exportMode: ExportModeSchema,
  status: z.enum(['UNVERIFIED', 'PASSED', 'FAILED']),
  descriptorValid: z.boolean(),
  frameReferencesValid: z.boolean(),
  mediaIntegrityValid: z.boolean(),
  requiredAttachmentsValid: z.boolean(),
  assetExportConstraintsValid: z.boolean(),
  verifiedAt: IsoTimestampSchema.nullable(),
  verifierIdOrTool: NonEmptyIdSchema.nullable(),
  evidence: z.record(z.string(), z.unknown()).default({}),
});

export const PackageExportVerificationRecordSchema = z.object({
  verificationId: NonEmptyIdSchema,
  packageId: PackageIdSchema,
  targetId: RuntimeTargetIdSchema,
  contractVersion: SemverSchema,
  exportMode: ExportModeSchema,
  status: z.enum(['UNVERIFIED', 'PASSED', 'FAILED']),
  manifestValid: z.boolean(),
  allMediaChecksumsValid: z.boolean(),
  dependenciesResolved: z.boolean(),
  allReferencedAssetsValid: z.boolean(),
  packageStructureValid: z.boolean(),
  targetContractRequirementsMet: z.boolean(),
  verifiedAt: IsoTimestampSchema.nullable(),
  verifierIdOrTool: NonEmptyIdSchema.nullable(),
  evidence: z.record(z.string(), z.unknown()).default({}),
});

export const VersionGovernanceRecordsSchema = z.object({
  technicalValidation: TechnicalValidationRecordSchema,
  editorialApproval: EditorialApprovalRecordSchema,
  runtimeCompatibility: z.record(z.string(), RuntimeCompatibilityRecordSchema).default({}),
  assetExportVerifications: z.record(z.string(), AssetExportVerificationRecordSchema).default({}),
});

export interface ReadinessEvaluation {
  ready: boolean;
  reasons: string[];
}

export function makeTargetKey(targetId: string, contractVersion: string): string {
  return `${targetId}@${contractVersion}`;
}

export function makeExportTargetKey(
  targetId: string,
  contractVersion: string,
  exportMode: z.infer<typeof ExportModeSchema>,
): string {
  return `${targetId}@${contractVersion}@${exportMode}`;
}

/**
 * Evaluates per-asset, per-target RUNTIME_READY independently of PackageExportVerificationRecord.
 */
export function evaluateAssetRuntimeReady(
  records: z.infer<typeof VersionGovernanceRecordsSchema>,
  targetId: string,
  contractVersion: string,
  exportMode: z.infer<typeof ExportModeSchema>,
): ReadinessEvaluation {
  const reasons: string[] = [];

  if (records.technicalValidation.status !== 'PASSED') {
    reasons.push(
      `Technical validation is "${records.technicalValidation.status}", expected "PASSED"`,
    );
  }

  if (records.editorialApproval.status !== 'APPROVED') {
    reasons.push(`Editorial approval is "${records.editorialApproval.status}", expected "APPROVED"`);
  }

  const targetKey = makeTargetKey(targetId, contractVersion);
  const compat = records.runtimeCompatibility[targetKey];
  if (!compat || compat.status !== 'COMPATIBLE') {
    reasons.push(
      `Runtime compatibility for ${targetKey} is "${compat?.status ?? 'UNVERIFIED'}", expected "COMPATIBLE"`,
    );
  }

  const exportKey = makeExportTargetKey(targetId, contractVersion, exportMode);
  const assetExport = records.assetExportVerifications[exportKey];
  if (
    !assetExport ||
    assetExport.status !== 'PASSED' ||
    !assetExport.descriptorValid ||
    !assetExport.frameReferencesValid ||
    !assetExport.mediaIntegrityValid ||
    !assetExport.requiredAttachmentsValid ||
    !assetExport.assetExportConstraintsValid
  ) {
    reasons.push(
      `Asset export verification for ${exportKey} is "${assetExport?.status ?? 'UNVERIFIED'}", expected "PASSED"`,
    );
  }

  return {
    ready: reasons.length === 0,
    reasons,
  };
}

export type QAFinding = z.infer<typeof QAFindingSchema>;
export type ReconstructionQAPolicy = z.infer<typeof ReconstructionQAPolicySchema>;
export type TechnicalValidationRecord = z.infer<typeof TechnicalValidationRecordSchema>;
export type EditorialApprovalRecord = z.infer<typeof EditorialApprovalRecordSchema>;
export type RuntimeCompatibilityRecord = z.infer<typeof RuntimeCompatibilityRecordSchema>;
export type AssetExportVerificationRecord = z.infer<typeof AssetExportVerificationRecordSchema>;
export type PackageExportVerificationRecord = z.infer<typeof PackageExportVerificationRecordSchema>;
export type VersionGovernanceRecords = z.infer<typeof VersionGovernanceRecordsSchema>;
