import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import {
  type AssetVersion,
  type UniversalAsset,
  makeExportTargetKey,
  makeTargetKey,
} from '../src/contracts/index.ts';
import {
  LibraryQueryService,
  LibraryWorkflowService,
  PackageExportService,
  ReadinessService,
} from '../src/library/index.ts';
import {
  RPG_SAVE_APP_ID,
  RPG_SAVE_MAGIC,
  SaveArchiveService,
  computeSha256Hex,
  createLocalStorageAdapters,
  resolveStorageConfig,
} from '../src/storage/index.ts';

const NOW = '2026-12-11T02:00:00.000Z';
const TARGET_ID = 'phaser-2d-v1';
const CONTRACT_VER = '1.0.0';
const EXPORT_MODE = 'canonical_frames' as const;

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makePngBytes(tag: number): Uint8Array {
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    tag, 1, 2, 3, 4, 5, 6, 7, 8,
  ]);
}

function createBundle(prefix: string) {
  const dir = makeTempDir(prefix);
  const config = resolveStorageConfig({
    RPG_EXECUTION_MODE: 'local',
    RPG_STORAGE_BACKEND: 'local_sqlite_fs',
    RPG_LOCAL_SQLITE_PATH: path.join(dir, 'library.db'),
    RPG_LOCAL_BLOB_DIR: path.join(dir, 'blobs'),
    RPG_LOCAL_CHECKPOINTS_DIR: path.join(dir, 'checkpoints'),
  });
  const bundle = createLocalStorageAdapters(config);
  const workflow = new LibraryWorkflowService({
    repository: bundle.repository,
    blobStore: bundle.blobStore,
  });
  const readiness = new ReadinessService({
    repository: bundle.repository,
    blobStore: bundle.blobStore,
  });
  const exporter = new PackageExportService({
    repository: bundle.repository,
    blobStore: bundle.blobStore,
  });
  const query = new LibraryQueryService({
    repository: bundle.repository,
    blobStore: bundle.blobStore,
  });
  return { dir, config, bundle, workflow, readiness, exporter, query };
}

function buildOriginalAsset(params: {
  assetId: string;
  slug: string;
  assetKind?: UniversalAsset['assetKind'];
  logicalCategory?: string;
  versionId: string;
  blobSha256: string;
  tags?: string[];
  calibrated?: boolean;
}): { asset: UniversalAsset; version: AssetVersion } {
  const asset: UniversalAsset = {
    assetId: params.assetId,
    slug: params.slug,
    assetKind: params.assetKind ?? 'monster',
    logicalCategory: params.logicalCategory ?? 'creature',
    currentPreferredVersionId: params.versionId,
    tags: params.tags ?? ['stage4', 'pixel'],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const version: AssetVersion = {
    assetId: params.assetId,
    versionId: params.versionId,
    semver: '1.0.0',
    alphaProfile: 'binary_pixel_art',
    versionRelationships: {
      versionClass: 'ORIGINAL',
      derivationOperation: 'upload',
      rootOriginalVersionId: params.versionId,
      parentVersionId: null,
      restoredFromVersionId: null,
      supersededByVersionId: null,
      compositeSourceRefs: [],
      sourceFileOriginalName: `${params.slug}.png`,
      sourceBlobSha256: params.blobSha256,
      authorId: 'artist-1',
      createdAt: NOW,
      originalityAttestation: true,
    },
    metrics: {
      originalSourceDimensions: { width: 128, height: 128 },
      logicalPixelGridDimensions: { width: 128, height: 128 },
      gridScaleOrTransform: null,
      normalizationStatus: 'VERIFIED_LOGICAL_GRID',
      worldScaleCalibration: params.calibrated
        ? {
            status: 'CALIBRATED',
            pixelsPerWorldUnit: 32,
            calibratedBy: 'scale-tech-1',
            calibratedAt: NOW,
          }
        : { status: 'UNVERIFIED', pixelsPerWorldUnit: null },
      defaultPivot: { x: 64, y: 114 },
      collisionFootprint: { shape: 'circle', offsetX: 0, offsetY: 0, radius: 16 },
    },
    structure: {
      layers: [
        {
          layerId: 'layer-base',
          name: 'Base Layer',
          logicalCategory: 'body',
          subPartRole: null,
          renderSlot: 'body_mid',
          baseZOrder: 20,
          directionalZOverrides: {},
          localMetrics: {
            originalSourceDimensions: { width: 128, height: 128 },
            logicalPixelGridDimensions: { width: 128, height: 128 },
            gridScaleOrTransform: null,
            normalizationStatus: 'VERIFIED_LOGICAL_GRID',
            worldScaleCalibration: params.calibrated
              ? {
                  status: 'CALIBRATED',
                  pixelsPerWorldUnit: 32,
                  calibratedBy: 'scale-tech-1',
                  calibratedAt: NOW,
                }
              : { status: 'UNVERIFIED', pixelsPerWorldUnit: null },
            localOrigin: { x: 64, y: 114 },
            localGroundBaselineY: 114,
          },
          behavior: {
            visibleByDefault: true,
            removable: false,
            swappable: false,
            recolorIsolated: true,
          },
          occlusion: {
            occludesRegionsByDirection: {},
            requiresUnderlyingCoverage: false,
            maskPolicy: 'none',
          },
          dependencies: {
            requiresLayerIds: [],
            conflictsWithLayerIds: [],
            socketBinding: null,
          },
          sourceProvenance: {
            rootOriginalVersionId: params.versionId,
            parentVersionId: null,
            derivationOperation: 'upload',
            sourceBlobSha256: params.blobSha256,
            restoredFromVersionId: null,
          },
        },
      ],
      directionScheme: '4_dir',
      directions: {},
      animationSet: null,
    },
    attachments: {
      providedSockets: [],
      targetSocketId: null,
      proportionProfiles: {},
    },
    records: {
      technicalValidation: {
        status: 'PENDING',
        assetTechnicalReport: null,
        animationQAReport: null,
        validatorVersion: 'qa-2.0.0',
        validatedAt: null,
        evidence: {},
      },
      editorialApproval: {
        status: 'PENDING',
        versionId: params.versionId,
        reviewerId: null,
        decidedAt: null,
        policyVersion: null,
        decisionHistory: [],
      },
      runtimeCompatibility: {},
      assetExportVerifications: {},
    },
  };

  return { asset, version };
}

async function promoteVersionToRuntimeReady(
  workflow: LibraryWorkflowService,
  assetId: string,
  versionId: string,
  options?: { targetRequiresWorldScale?: boolean },
) {
  const tech = await workflow.recordTechnicalValidation(assetId, versionId, {
    status: 'PASSED',
    assetTechnicalReport: { advisory: false, findings: [] },
    animationQAReport: null,
    validatorVersion: 'qa-2.0.0',
    validatedAt: NOW,
    evidence: { checked: true },
  });
  expect(tech.ok).toBe(true);

  const edit = await workflow.decideEditorialApproval({
    assetId,
    versionId,
    decision: 'APPROVE',
    reviewerId: 'lead-reviewer',
    policyVersion: 'policy-2026.1',
    decidedAt: NOW,
  });
  expect(edit.ok).toBe(true);

  const compat = await workflow.recordRuntimeCompatibility(assetId, versionId, {
    targetId: TARGET_ID,
    contractVersion: CONTRACT_VER,
    status: 'COMPATIBLE',
    worldScaleCalibrationRequired: Boolean(options?.targetRequiresWorldScale),
    checkedAt: NOW,
    verifierIdOrTool: 'compat-checker-1',
    evidence: {},
  });
  expect(compat.ok).toBe(true);

  const exportVer = await workflow.verifyAndRecordAssetExport({
    assetId,
    versionId,
    targetId: TARGET_ID,
    contractVersion: CONTRACT_VER,
    exportMode: EXPORT_MODE,
    targetRequiresWorldScale: options?.targetRequiresWorldScale,
    verifierIdOrTool: 'asset-exporter-1',
    verifiedAt: NOW,
  });
  expect(exportVer.ok).toBe(true);
  if (exportVer.ok) {
    expect(exportVer.value.status).toBe('PASSED');
  }
}

function buildRawEncryptedBundle(
  entries: Array<{ path: string; bytes: Uint8Array }>,
  password: string,
): Uint8Array {
  const index: Array<{ path: string; offset: number; byteLength: number }> = [];
  let total = 0;
  for (const e of entries) {
    index.push({ path: e.path, offset: total, byteLength: e.bytes.byteLength });
    total += e.bytes.byteLength;
  }
  const idxBuf = Buffer.from(JSON.stringify(index), 'utf8');
  const rawBundle = Buffer.allocUnsafe(4 + idxBuf.byteLength + total);
  rawBundle.writeUInt32BE(idxBuf.byteLength, 0);
  idxBuf.copy(rawBundle, 4);
  let cursor = 4 + idxBuf.byteLength;
  for (const e of entries) {
    Buffer.from(e.bytes).copy(rawBundle, cursor);
    cursor += e.bytes.byteLength;
  }

  const compressed = zlib.gzipSync(rawBundle);
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const kdf = {
    algorithm: 'scrypt' as const,
    saltHex: salt.toString('hex'),
    N: 16384,
    r: 8,
    p: 1,
    keyLen: 32 as const,
  };
  const key = crypto.scryptSync(password, salt, 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 64 * 1024 * 1024 });
  const createdAt = NOW;
  const headerCore = {
    formatVersion: 1,
    appId: RPG_SAVE_APP_ID,
    minCompatibleSchemaVersion: 1,
    createdAt,
    kdf,
    ivHex: iv.toString('hex'),
    compression: 'gzip' as const,
  };
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(headerCore), 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const headerBytes = Buffer.from(
    JSON.stringify({
      formatVersion: 1,
      appId: RPG_SAVE_APP_ID,
      minCompatibleSchemaVersion: 1,
      createdAt,
      kdf,
      cipher: {
        algorithm: 'aes-256-gcm',
        ivHex: iv.toString('hex'),
        authTagHex: authTag.toString('hex'),
        compression: 'gzip',
      },
    }),
    'utf8',
  );
  const out = Buffer.allocUnsafe(RPG_SAVE_MAGIC.byteLength + 4 + headerBytes.byteLength + ciphertext.byteLength);
  RPG_SAVE_MAGIC.copy(out, 0);
  out.writeUInt32BE(headerBytes.byteLength, RPG_SAVE_MAGIC.byteLength);
  headerBytes.copy(out, RPG_SAVE_MAGIC.byteLength + 4);
  ciphertext.copy(out, RPG_SAVE_MAGIC.byteLength + 4 + headerBytes.byteLength);
  return new Uint8Array(out);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('M2 Stage 4 Lifecycle, Governance, Readiness, Package Export & Query Integration', () => {
  it('supports asset creation, metadata updates preserving historical versions, immutable version append, provenance, and superseding', async () => {
    const { bundle, workflow, query } = createBundle('rpg-s4-lifecycle-');
    try {
      const png1 = makePngBytes(1);
      const sha1 = computeSha256Hex(png1);
      const orig = buildOriginalAsset({
        assetId: 'asset-knight',
        slug: 'knight_v1',
        assetKind: 'character_body',
        logicalCategory: 'hero',
        versionId: 'ver-orig',
        blobSha256: sha1,
      });

      const createRes = await workflow.createAssetWithBlobs({
        asset: orig.asset,
        initialVersion: orig.version,
        blobs: [{ bytes: png1, mimeType: 'image/png', role: 'ORIGINAL' }],
      });
      expect(createRes.ok).toBe(true);

      // Update descriptive metadata ONLY — must not touch historical version content
      const metaUpdate = await workflow.updateAssetMetadata('asset-knight', {
        slug: 'knight_renamed',
        tags: ['hero', 'armored'],
        updatedAt: '2026-12-11T02:05:00.000Z',
      });
      expect(metaUpdate.ok && metaUpdate.value.slug).toBe('knight_renamed');

      const v1AfterMeta = await bundle.repository.getVersion('asset-knight', 'ver-orig');
      expect(v1AfterMeta.ok && v1AfterMeta.value?.versionRelationships.sourceFileOriginalName).toBe(
        'knight_v1.png',
      );

      // Append derived immutable version (recolor)
      const png2 = makePngBytes(2);
      const sha2 = computeSha256Hex(png2);
      const v2: AssetVersion = {
        ...orig.version,
        versionId: 'ver-recolor-2',
        semver: '1.1.0',
        versionRelationships: {
          ...orig.version.versionRelationships,
          versionClass: 'CANDIDATE',
          derivationOperation: 'recolor',
          rootOriginalVersionId: 'ver-orig',
          parentVersionId: 'ver-orig',
          sourceBlobSha256: sha2,
          createdAt: '2026-12-11T02:10:00.000Z',
        },
        structure: {
          ...orig.version.structure,
          layers: [
            {
              ...orig.version.structure.layers[0],
              sourceProvenance: {
                rootOriginalVersionId: 'ver-orig',
                parentVersionId: 'ver-orig',
                derivationOperation: 'recolor',
                sourceBlobSha256: sha2,
                restoredFromVersionId: null,
              },
            },
          ],
        },
        records: {
          ...orig.version.records,
          editorialApproval: {
            status: 'PENDING',
            versionId: 'ver-recolor-2',
            reviewerId: null,
            decidedAt: null,
            policyVersion: null,
            decisionHistory: [],
          },
        },
      };

      const appendRes = await workflow.appendAssetVersion({
        assetId: 'asset-knight',
        version: v2,
        blobs: [{ bytes: png2, mimeType: 'image/png', role: 'CANONICAL_FRAME' }],
        setAsPreferred: true,
        supersedePreviousVersionId: 'ver-orig',
      });
      expect(appendRes.ok).toBe(true);

      // Reject broken provenance (nonexistent parent)
      const badParent: AssetVersion = {
        ...v2,
        versionId: 'ver-bad-parent',
        versionRelationships: {
          ...v2.versionRelationships,
          parentVersionId: 'missing-parent',
        },
        records: {
          ...v2.records,
          editorialApproval: { ...v2.records.editorialApproval, versionId: 'ver-bad-parent' },
        },
      };
      const badAppend = await workflow.appendAssetVersion({
        assetId: 'asset-knight',
        version: badParent,
      });
      expect(badAppend.ok).toBe(false);

      // Reject selecting superseded version as preferred
      const selectSuperseded = await workflow.selectPreferredVersion('asset-knight', 'ver-orig');
      expect(selectSuperseded.ok).toBe(false);

      // Retrieve history & provenance
      const details = await query.getAssetDetails({ slug: 'knight_renamed' });
      expect(details.ok && details.value?.versions).toHaveLength(2);
      expect(details.ok && details.value?.preferredVersion?.versionId).toBe('ver-recolor-2');

      const prov = await query.inspectAssetProvenance('asset-knight');
      expect(prov.ok).toBe(true);
      if (prov.ok) {
        const entryV2 = prov.value.versions.find((x) => x.versionId === 'ver-recolor-2')!;
        expect(entryV2.lineageToRoot).toEqual(['ver-recolor-2', 'ver-orig']);
        const entryV1 = prov.value.versions.find((x) => x.versionId === 'ver-orig')!;
        expect(entryV1.supersededByVersionId).toBe('ver-recolor-2');
      }
    } finally {
      bundle.close();
    }
  });

  it('enforces 5 independent governance records, rejects invalid relationships, and protects readiness against tech-only/revocation/superseding', async () => {
    const { bundle, workflow, readiness, exporter } = createBundle('rpg-s4-gov-');
    try {
      const png1 = makePngBytes(10);
      const sha1 = computeSha256Hex(png1);
      const f1 = buildOriginalAsset({
        assetId: 'asset-slime',
        slug: 'forest_slime',
        versionId: 'ver-1',
        blobSha256: sha1,
        calibrated: false,
      });
      await workflow.createAssetWithBlobs({
        asset: f1.asset,
        initialVersion: f1.version,
        blobs: [{ bytes: png1, mimeType: 'image/png', role: 'ORIGINAL' }],
      });

      // Technical validation PASS does NOT auto-grant editorial approval or readiness
      const techOk = await workflow.recordTechnicalValidation('asset-slime', 'ver-1', {
        status: 'PASSED',
        assetTechnicalReport: { advisory: false, findings: [] },
        animationQAReport: null,
        validatorVersion: 'qa-2.0.0',
        validatedAt: NOW,
        evidence: {},
      });
      expect(techOk.ok).toBe(true);

      const govAfterTech = await bundle.repository.getVersion('asset-slime', 'ver-1');
      expect(govAfterTech.ok && govAfterTech.value?.records.editorialApproval.status).toBe('PENDING');

      const rTechOnly = await readiness.evaluateAssetReadiness({
        assetId: 'asset-slime',
        versionId: 'ver-1',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
      });
      expect(rTechOnly.ok && rTechOnly.value.runtimeReady).toBe(false);

      // Unapproved asset rejected from Runtime Deployment Package
      const unapprovedPkg = await exporter.exportRuntimeDeploymentPackage({
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
        includedVersions: [{ assetId: 'asset-slime', versionId: 'ver-1' }],
        verifierIdOrTool: 'pkg-exp-1',
      });
      expect(unapprovedPkg.ok).toBe(false);
      if (!unapprovedPkg.ok) expect(unapprovedPkg.error.code).toBe('NOT_EDITORIAL_APPROVED');

      // Invalid governance relationships rejected:
      // a) PASSED technical validation with FAIL finding
      const badTech = await workflow.recordTechnicalValidation('asset-slime', 'ver-1', {
        status: 'PASSED',
        assetTechnicalReport: {
          advisory: false,
          findings: [{ code: 'HOLE', domain: 'alpha', severity: 'FAIL', message: 'alpha hole' }],
        },
        animationQAReport: null,
        validatorVersion: 'qa-2.0.0',
        validatedAt: NOW,
        evidence: {},
      });
      expect(badTech.ok).toBe(false);

      // b) Revoking a PENDING editorial approval
      const badRevoke = await workflow.decideEditorialApproval({
        assetId: 'asset-slime',
        versionId: 'ver-1',
        decision: 'REVOKE',
        reviewerId: 'rev-1',
        policyVersion: 'p-1',
      });
      expect(badRevoke.ok).toBe(false);

      // c) Marking COMPATIBLE with worldScaleCalibrationRequired=true on uncalibrated asset
      const badCompat = await workflow.recordRuntimeCompatibility('asset-slime', 'ver-1', {
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        status: 'COMPATIBLE',
        worldScaleCalibrationRequired: true,
        checkedAt: NOW,
        verifierIdOrTool: 'compat-1',
        evidence: {},
      });
      expect(badCompat.ok).toBe(false);

      // d) Saving AssetExportVerificationRecord with mismatched assetId
      const badAev = await workflow.saveAssetExportVerificationRecord('asset-slime', 'ver-1', {
        verificationId: 'aev-mismatch',
        assetId: 'wrong-asset',
        versionId: 'ver-1',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
        status: 'PASSED',
        descriptorValid: true,
        frameReferencesValid: true,
        mediaIntegrityValid: true,
        requiredAttachmentsValid: true,
        assetExportConstraintsValid: true,
        verifiedAt: NOW,
        verifierIdOrTool: 'exp-1',
        evidence: {},
      });
      expect(badAev.ok).toBe(false);

      // Promote fully -> RUNTIME_READY
      await promoteVersionToRuntimeReady(workflow, 'asset-slime', 'ver-1');
      const rReady = await readiness.evaluateAssetReadiness({
        assetId: 'asset-slime',
        versionId: 'ver-1',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
      });
      expect(rReady.ok && rReady.value.runtimeReady).toBe(true);

      // Revoking editorial approval invalidates RUNTIME_READY immediately
      const revokeRes = await workflow.decideEditorialApproval({
        assetId: 'asset-slime',
        versionId: 'ver-1',
        decision: 'REVOKE',
        reviewerId: 'rev-2',
        policyVersion: 'p-1',
        notes: 'palette defect found',
      });
      expect(revokeRes.ok && revokeRes.value.status).toBe('REVOKED');

      const rAfterRevoke = await readiness.evaluateAssetReadiness({
        assetId: 'asset-slime',
        versionId: 'ver-1',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
      });
      expect(rAfterRevoke.ok && !rAfterRevoke.value.runtimeReady).toBe(true);

      // Re-approve, then supersede by ver-2 -> ver-1 loses RUNTIME_READY
      await workflow.decideEditorialApproval({
        assetId: 'asset-slime',
        versionId: 'ver-1',
        decision: 'APPROVE',
        reviewerId: 'rev-2',
        policyVersion: 'p-1',
      });
      const v2: AssetVersion = {
        ...f1.version,
        versionId: 'ver-2',
        semver: '1.0.1',
        versionRelationships: {
          ...f1.version.versionRelationships,
          versionClass: 'CANDIDATE',
          derivationOperation: 'pixel_edit',
          rootOriginalVersionId: 'ver-1',
          parentVersionId: 'ver-1',
        },
        records: {
          ...f1.version.records,
          editorialApproval: {
            status: 'PENDING',
            versionId: 'ver-2',
            reviewerId: null,
            decidedAt: null,
            policyVersion: null,
            decisionHistory: [],
          },
        },
      };
      await workflow.appendAssetVersion({
        assetId: 'asset-slime',
        version: v2,
        supersedePreviousVersionId: 'ver-1',
        setAsPreferred: true,
      });
      const rSuperseded = await readiness.evaluateAssetReadiness({
        assetId: 'asset-slime',
        versionId: 'ver-1',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
      });
      expect(rSuperseded.ok && !rSuperseded.value.runtimeReady).toBe(true);
    } finally {
      bundle.close();
    }
  });

  it('exports Inspection & Runtime packages, rejects missing dependencies & corrupted blobs, and survives encrypted .rpgsave round-trip', async () => {
    const src = createBundle('rpg-s4-pkg-src-');
    const dst = createBundle('rpg-s4-pkg-dst-');
    const saveSvc = new SaveArchiveService();

    try {
      const pngBody = makePngBytes(30);
      const shaBody = computeSha256Hex(pngBody);
      const bodyFixture = buildOriginalAsset({
        assetId: 'asset-body',
        slug: 'hero_body',
        assetKind: 'character_body',
        logicalCategory: 'base_body',
        versionId: 'ver-body-1',
        blobSha256: shaBody,
        calibrated: true,
      });
      await src.workflow.createAssetWithBlobs({
        asset: bodyFixture.asset,
        initialVersion: bodyFixture.version,
        blobs: [{ bytes: pngBody, mimeType: 'image/png', role: 'ORIGINAL' }],
      });

      const pngCape = makePngBytes(31);
      const shaCape = computeSha256Hex(pngCape);
      const capeFixture = buildOriginalAsset({
        assetId: 'asset-cape',
        slug: 'traveler_cape',
        assetKind: 'equipment',
        logicalCategory: 'cape',
        versionId: 'ver-cape-1',
        blobSha256: shaCape,
        calibrated: true,
      });
      await src.workflow.createAssetWithBlobs({
        asset: capeFixture.asset,
        initialVersion: capeFixture.version,
        blobs: [{ bytes: pngCape, mimeType: 'image/png', role: 'ORIGINAL' }],
      });

      // Composite version referencing body + cape
      const compFixture = buildOriginalAsset({
        assetId: 'asset-hero-comp',
        slug: 'hero_with_cape',
        assetKind: 'composite_assembly',
        logicalCategory: 'character_composite',
        versionId: 'ver-comp-1',
        blobSha256: shaBody,
        calibrated: true,
      });
      compFixture.version.compositeAssembly = {
        coordinateSpace: {
          conventionId: 'ground_origin_y0',
          sharedOrigin: { x: 0, y: 0 },
          sharedGroundBaselineY: 0,
          yAxisDirection: 'down_positive',
        },
        attachedAssets: [
          { instanceSlotId: 'cape_slot', assetId: 'asset-cape', versionId: 'ver-cape-1' },
        ],
        assemblyOverrides: [],
      };
      await src.workflow.createAssetWithBlobs({
        asset: compFixture.asset,
        initialVersion: compFixture.version,
        blobs: [],
      });

      // Inspection Package succeeds even BEFORE editorial approval and carries deploymentEligible: false
      const inspRes = await src.exporter.exportInspectionPackage({
        purpose: 'qa_review',
        includedVersions: [{ assetId: 'asset-hero-comp', versionId: 'ver-comp-1' }],
      });
      expect(inspRes.ok).toBe(true);
      if (inspRes.ok) {
        expect(inspRes.value.package.deploymentEligible).toBe(false);
        expect(inspRes.value.versions[0].versionRelationships.sourceFileOriginalName).toBe(
          'hero_with_cape.png',
        );
      }

      // Promote all three assets to RUNTIME_READY
      await promoteVersionToRuntimeReady(src.workflow, 'asset-body', 'ver-body-1', {
        targetRequiresWorldScale: true,
      });
      await promoteVersionToRuntimeReady(src.workflow, 'asset-cape', 'ver-cape-1', {
        targetRequiresWorldScale: true,
      });
      await promoteVersionToRuntimeReady(src.workflow, 'asset-hero-comp', 'ver-comp-1', {
        targetRequiresWorldScale: true,
      });

      // Missing dependency detection: exporting asset-hero-comp WITHOUT asset-cape fails
      const missingDepPkg = await src.exporter.exportRuntimeDeploymentPackage({
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
        includedVersions: [{ assetId: 'asset-hero-comp', versionId: 'ver-comp-1' }],
        targetRequiresWorldScale: true,
        verifierIdOrTool: 'pkg-exp-1',
      });
      expect(missingDepPkg.ok).toBe(false);
      if (!missingDepPkg.ok) {
        expect(missingDepPkg.error.code).toBe('PACKAGE_READINESS_FAILED');
        expect(missingDepPkg.error.message).toContain('asset-cape:ver-cape-1');
      }

      // Valid Runtime Deployment Package export with all dependencies included
      const pkgRes = await src.exporter.exportRuntimeDeploymentPackage({
        packageId: 'pkg-hero-bundle-1',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
        includedVersions: [
          { assetId: 'asset-cape', versionId: 'ver-cape-1' },
          { assetId: 'asset-hero-comp', versionId: 'ver-comp-1' },
        ],
        targetRequiresWorldScale: true,
        verifierIdOrTool: 'pkg-exp-1',
      });
      expect(pkgRes.ok).toBe(true);
      if (!pkgRes.ok) throw pkgRes.error;

      expect(pkgRes.value.readiness.packageRuntimeReady).toBe(true);
      const compDesc = pkgRes.value.descriptorsByKey['asset-hero-comp:ver-comp-1'];
      expect(compDesc).toBeDefined();
      expect('versionRelationships' in compDesc).toBe(false);
      expect('records' in compDesc).toBe(false);

      // Failed PackageExportVerificationRecord invalidates PACKAGE_RUNTIME_READY even if assets are ready
      const invalidPev = await src.workflow.savePackageExportVerificationRecord('pkg-hero-bundle-1', {
        ...pkgRes.value.deploymentPackage.packageExportVerification,
        status: 'FAILED',
        allMediaChecksumsValid: false,
      });
      expect(invalidPev.ok).toBe(true);
      const pkgEvalFailed = await src.readiness.evaluatePackageReadiness('pkg-hero-bundle-1', {
        targetRequiresWorldScale: true,
      });
      expect(pkgEvalFailed.ok && !pkgEvalFailed.value.packageRuntimeReady).toBe(true);

      // Restore passing PackageExportVerificationRecord before backup
      await src.workflow.savePackageExportVerificationRecord(
        'pkg-hero-bundle-1',
        pkgRes.value.deploymentPackage.packageExportVerification,
      );

      // Query & inspection checks
      const readyAssets = await src.query.searchAssets({
        assetKind: 'composite_assembly',
        runtimeReadyFor: {
          targetId: TARGET_ID,
          contractVersion: CONTRACT_VER,
          exportMode: EXPORT_MODE,
          targetRequiresWorldScale: true,
        },
      });
      expect(readyAssets.ok && readyAssets.value.map((a) => a.assetId)).toEqual(['asset-hero-comp']);

      const depInspect = await src.query.inspectPackageDependencies('pkg-hero-bundle-1', {
        targetRequiresWorldScale: true,
      });
      expect(depInspect.ok && depInspect.value.missingDependencies).toEqual([]);
      expect(depInspect.ok && depInspect.value.unreadyAssets).toEqual([]);

      const bodyProv = await src.query.inspectAssetProvenance('asset-cape');
      expect(bodyProv.ok && bodyProv.value.downstreamDependents.length).toBeGreaterThan(0);

      const refAudit = await src.query.auditLibraryReferences();
      expect(refAudit.ok && refAudit.value.healthy).toBe(true);

      // Encrypted save/restore round-trip preserving governance + deployment packages
      const pass = 'Stage4-Secret-Passphrase-2026!';
      const saveOut = await saveSvc.exportEncryptedSave(src.bundle.coordinator, pass);
      expect(saveOut.ok).toBe(true);
      if (!saveOut.ok) throw saveOut.error;

      // Verify password NEVER appears inside exported archive bytes
      expect(Buffer.from(saveOut.value.archiveBytes).includes(Buffer.from(pass, 'utf8'))).toBe(false);

      const restoreOut = await saveSvc.restoreFromEncryptedSave(
        dst.bundle.coordinator,
        saveOut.value.archiveBytes,
        pass,
        { checkpointsDir: dst.config.local.checkpointsDir },
      );
      expect(restoreOut.ok).toBe(true);
      if (!restoreOut.ok) throw restoreOut.error;

      const dstPkgReady = await dst.readiness.evaluatePackageReadiness('pkg-hero-bundle-1', {
        targetRequiresWorldScale: true,
      });
      expect(dstPkgReady.ok && dstPkgReady.value.packageRuntimeReady).toBe(true);
      const dstAudit = await dst.query.auditLibraryReferences();
      expect(dstAudit.ok && dstAudit.value.healthy).toBe(true);

      // Corrupt a blob on disk -> reference audit & readiness detect corrupted blob
      const blobBinPath = path.join(
        dst.config.local.blobRootDir,
        'blobs',
        shaCape.slice(0, 2),
        `${shaCape}.bin`,
      );
      fs.writeFileSync(blobBinPath, Uint8Array.from([0xde, 0xad, 0xbe, 0xef]));
      const corruptedAudit = await dst.query.auditLibraryReferences();
      expect(corruptedAudit.ok && !corruptedAudit.value.healthy).toBe(true);
      expect(corruptedAudit.ok && corruptedAudit.value.corruptedBlobs.some((b) => b.sha256 === shaCape)).toBe(
        true,
      );
    } finally {
      src.bundle.close();
      dst.bundle.close();
    }
  });
});

describe('M2 Stage 4F Archive Security, Decompression Bomb, WAL/SHM & Streaming Multipart Upload', () => {
  it('blocks decompression bombs, traversal paths, unexpected entries, header AAD tampering, and preserves Library on failed restore', async () => {
    const src = createBundle('rpg-s4-sec-src-');
    const dst = createBundle('rpg-s4-sec-dst-');
    const saveSvc = new SaveArchiveService();

    try {
      const png1 = makePngBytes(77);
      const sha1 = computeSha256Hex(png1);
      const f1 = buildOriginalAsset({
        assetId: 'asset-sec-1',
        slug: 'sec_slime',
        versionId: 'ver-sec-1',
        blobSha256: sha1,
      });
      await src.workflow.createAssetWithBlobs({
        asset: f1.asset,
        initialVersion: f1.version,
        blobs: [{ bytes: png1, mimeType: 'image/png', role: 'ORIGINAL' }],
      });

      const keepPng = makePngBytes(88);
      const keepSha = computeSha256Hex(keepPng);
      const fKeep = buildOriginalAsset({
        assetId: 'asset-keep',
        slug: 'keep_alive',
        versionId: 'ver-keep-1',
        blobSha256: keepSha,
      });
      await dst.workflow.createAssetWithBlobs({
        asset: fKeep.asset,
        initialVersion: fKeep.version,
        blobs: [{ bytes: keepPng, mimeType: 'image/png', role: 'ORIGINAL' }],
      });

      const pass = 'Sec-Test-Pass-01';
      const exp1 = await saveSvc.exportEncryptedSave(src.bundle.coordinator, pass);
      const exp2 = await saveSvc.exportEncryptedSave(src.bundle.coordinator, pass);
      expect(exp1.ok && exp2.ok).toBe(true);
      if (!exp1.ok || !exp2.ok) throw new Error('export failed');

      // Unique salt and IV on every export
      expect(exp1.value.header.kdf.saltHex).not.toBe(exp2.value.header.kdf.saltHex);
      expect(exp1.value.header.cipher.ivHex).not.toBe(exp2.value.header.cipher.ivHex);

      // Header AAD tampering (modifying minCompatibleSchemaVersion or createdAt) fails GCM auth
      const hdrLen = Buffer.from(exp1.value.archiveBytes).readUInt32BE(8);
      const hdrObj = JSON.parse(
        Buffer.from(exp1.value.archiveBytes.subarray(12, 12 + hdrLen)).toString('utf8'),
      ) as { createdAt: string };
      hdrObj.createdAt = '2030-01-01T00:00:00.000Z';
      const tamperedHdrBuf = Buffer.from(JSON.stringify(hdrObj), 'utf8');
      const lenBuf = Buffer.allocUnsafe(4);
      lenBuf.writeUInt32BE(tamperedHdrBuf.byteLength, 0);
      const aadTampered = Buffer.concat([
        RPG_SAVE_MAGIC,
        lenBuf,
        tamperedHdrBuf,
        Buffer.from(exp1.value.archiveBytes.subarray(12 + hdrLen)),
      ]);
      const aadRes = await saveSvc.inspectEncryptedSave(new Uint8Array(aadTampered), pass);
      expect(aadRes.ok).toBe(false);
      if (!aadRes.ok) expect(aadRes.error.code).toBe('DECRYPTION_FAILED');

      // Decompression bomb protection (small compressed payload expanding beyond maxDecompressedBytes)
      const hugeZeros = Buffer.alloc(1024 * 1024, 0x41);
      const bombArchive = buildRawEncryptedBundle(
        [
          { path: 'manifest.json', bytes: hugeZeros },
          { path: 'database/library.sqlite', bytes: Buffer.from('x') },
          { path: 'settings/library-settings.json', bytes: Buffer.from('{}') },
        ],
        pass,
      );
      const bombRes = await saveSvc.inspectEncryptedSave(bombArchive, pass, dst.bundle.coordinator, {
        maxDecompressedBytes: 64 * 1024,
      });
      expect(bombRes.ok).toBe(false);
      if (!bombRes.ok) {
        expect(bombRes.error.code).toBe('ARCHIVE_VALIDATION_FAILED');
        expect(bombRes.error.message).toContain('decompression bomb');
      }

      // Path traversal entry inside encrypted inner bundle rejected
      const traversalArchive = buildRawEncryptedBundle(
        [
          { path: '../../etc/passwd', bytes: Buffer.from('root:x:0:0') },
          { path: 'manifest.json', bytes: Buffer.from('{}') },
        ],
        pass,
      );
      const travRes = await saveSvc.inspectEncryptedSave(traversalArchive, pass);
      expect(travRes.ok).toBe(false);
      if (!travRes.ok) {
        expect(travRes.error.code).toBe('ARCHIVE_VALIDATION_FAILED');
        expect(travRes.error.message).toContain('disallowed or unsafe entry path');
      }

      // Unexpected extra valid-looking blob entry rejected
      const extraArchive = buildRawEncryptedBundle(
        [
          { path: 'manifest.json', bytes: Buffer.from('{}') },
          { path: 'database/library.sqlite', bytes: Buffer.from('x') },
          { path: 'settings/library-settings.json', bytes: Buffer.from('{}') },
          { path: `blobs/${'e'.repeat(2)}/${'e'.repeat(64)}.bin`, bytes: Buffer.from('extra') },
        ],
        pass,
      );
      const extraRes = await saveSvc.inspectEncryptedSave(extraArchive, pass);
      expect(extraRes.ok).toBe(false);

      // WAL/SHM presence before restore: create stale WAL/SHM sidecars + uncheckpointed settings write
      dst.bundle.repository.setSetting('wal.active', { checked: true });
      const dstWalPath = `${dst.config.local.sqlitePath}-wal`;
      expect(fs.existsSync(dstWalPath)).toBe(true);

      // Failed restore does not damage active Library
      const badRestore = await saveSvc.restoreFromEncryptedSave(
        dst.bundle.coordinator,
        traversalArchive,
        pass,
        { checkpointsDir: dst.config.local.checkpointsDir },
      );
      expect(badRestore.ok).toBe(false);
      const keptStillThere = await dst.bundle.repository.getAssetBySlug('keep_alive');
      expect(keptStillThere.ok && keptStillThere.value?.assetId).toBe('asset-keep');
    } finally {
      src.bundle.close();
      dst.bundle.close();
    }
  });

  it('streams multipart/form-data inspect-upload & restore-upload without Base64 inflation and enforces upload byte limits', async () => {
    const src = createBundle('rpg-s4-stream-src-');
    const dst = createBundle('rpg-s4-stream-dst-');
    const saveSvc = new SaveArchiveService();

    const png = makePngBytes(91);
    const sha = computeSha256Hex(png);
    const f1 = buildOriginalAsset({
      assetId: 'asset-stream-1',
      slug: 'stream_slime',
      versionId: 'ver-stream-1',
      blobSha256: sha,
    });
    await src.workflow.createAssetWithBlobs({
      asset: f1.asset,
      initialVersion: f1.version,
      blobs: [{ bytes: png, mimeType: 'image/png', role: 'ORIGINAL' }],
    });

    const pass = 'Stream-Pass-2026!';
    const exp = await saveSvc.exportEncryptedSave(src.bundle.coordinator, pass);
    expect(exp.ok).toBe(true);
    if (!exp.ok) throw exp.error;

    const app = createStudioServerApp({ studioBundle: dst.bundle });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    // Separate capped server to test 413 byte limit rejection
    const cappedApp = createStudioServerApp({
      studioBundle: dst.bundle,
      maxUploadArchiveBytes: 256,
    });
    const cappedServer = await new Promise<ReturnType<typeof cappedApp.listen>>((resolve) => {
      const s = cappedApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = server.address();
      const cappedAddr = cappedServer.address();
      if (!addr || typeof addr === 'string' || !cappedAddr || typeof cappedAddr === 'string') {
        throw new Error('Expected TCP addresses');
      }

      // Oversized streaming upload fails cleanly with 413
      const cappedForm = new FormData();
      cappedForm.append('password', pass);
      cappedForm.append(
        'archive',
        new Blob([Buffer.from(exp.value.archiveBytes)], { type: 'application/octet-stream' }),
        'backup.rpgsave',
      );
      const overRes = await fetch(`http://127.0.0.1:${cappedAddr.port}/api/library/save/inspect-upload`, {
        method: 'POST',
        body: cappedForm,
      });
      expect(overRes.status).toBe(413);

      // Streaming inspect-upload succeeds
      const inspectForm = new FormData();
      inspectForm.append('password', pass);
      inspectForm.append(
        'archive',
        new Blob([Buffer.from(exp.value.archiveBytes)], { type: 'application/octet-stream' }),
        'backup.rpgsave',
      );
      const inspectRes = await fetch(`http://127.0.0.1:${addr.port}/api/library/save/inspect-upload`, {
        method: 'POST',
        body: inspectForm,
      });
      expect(inspectRes.status).toBe(200);
      const inspectJson = (await inspectRes.json()) as {
        ok: boolean;
        transport: string;
        summary: { counts: { assetCount: number } };
      };
      expect(inspectJson.ok).toBe(true);
      expect(inspectJson.transport).toBe('multipart_stream');
      expect(inspectJson.summary.counts.assetCount).toBe(1);

      // Streaming restore-upload succeeds
      const restoreForm = new FormData();
      restoreForm.append('password', pass);
      restoreForm.append('confirmReplace', 'true');
      restoreForm.append(
        'archive',
        new Blob([Buffer.from(exp.value.archiveBytes)], { type: 'application/octet-stream' }),
        'backup.rpgsave',
      );
      const restoreRes = await fetch(`http://127.0.0.1:${addr.port}/api/library/save/restore-upload`, {
        method: 'POST',
        body: restoreForm,
      });
      expect(restoreRes.status).toBe(200);

      // Query Stage 4E HTTP routes on restored server
      const listRes = await fetch(`http://127.0.0.1:${addr.port}/api/library/assets?slugContains=stream`);
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as { ok: boolean; assets: Array<{ assetId: string }> };
      expect(listJson.assets.map((a) => a.assetId)).toEqual(['asset-stream-1']);

      const auditRes = await fetch(`http://127.0.0.1:${addr.port}/api/library/audit/references`);
      expect(auditRes.status).toBe(200);
      const auditJson = (await auditRes.json()) as { ok: boolean; audit: { healthy: boolean } };
      expect(auditJson.audit.healthy).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await new Promise<void>((resolve) => cappedServer.close(() => resolve()));
      src.bundle.close();
      dst.bundle.close();
    }
  });
});
