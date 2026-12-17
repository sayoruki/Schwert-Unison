import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  SaveArchiveService,
  SqliteLibraryRepository,
  computeSha256Hex,
  createLocalStorageAdapters,
  resolveContentAddressedPath,
  resolveStorageConfig,
} from '../src/storage/index.ts';

const NOW = '2026-12-11T02:45:00.000Z';
const TARGET_ID = 'phaser-2d-v1';
const CONTRACT_VER = '1.0.0';
const EXPORT_MODE = 'canonical_frames' as const;

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makePngBytes(tag: number, totalBytes = 32): Uint8Array {
  const buf = Buffer.alloc(Math.max(16, totalBytes), tag);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  return new Uint8Array(buf);
}

function createPersistentEnv(dir: string): Record<string, string> {
  return {
    RPG_EXECUTION_MODE: 'local',
    RPG_STORAGE_BACKEND: 'local_sqlite_fs',
    RPG_LOCAL_SQLITE_PATH: path.join(dir, 'library.db'),
    RPG_LOCAL_BLOB_DIR: path.join(dir, 'blobs'),
    RPG_LOCAL_CHECKPOINTS_DIR: path.join(dir, 'checkpoints'),
  };
}

function createServicesFromDir(dir: string) {
  const config = resolveStorageConfig(createPersistentEnv(dir));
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

function buildOriginalHero(params: {
  assetId: string;
  slug: string;
  versionId: string;
  blobSha256: string;
}): { asset: UniversalAsset; version: AssetVersion } {
  const asset: UniversalAsset = {
    assetId: params.assetId,
    slug: params.slug,
    assetKind: 'character_body',
    logicalCategory: 'hero',
    currentPreferredVersionId: params.versionId,
    tags: ['stage5', 'acceptance', 'pixel'],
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
      authorId: 'artist-stage5',
      createdAt: NOW,
      originalityAttestation: true,
    },
    metrics: {
      originalSourceDimensions: { width: 128, height: 128 },
      logicalPixelGridDimensions: { width: 128, height: 128 },
      gridScaleOrTransform: null,
      normalizationStatus: 'VERIFIED_LOGICAL_GRID',
      worldScaleCalibration: {
        status: 'CALIBRATED',
        pixelsPerWorldUnit: 32,
        calibratedBy: 'scale-tech-1',
        calibratedAt: NOW,
      },
      defaultPivot: { x: 64, y: 114 },
      collisionFootprint: { shape: 'circle', offsetX: 0, offsetY: 0, radius: 16 },
    },
    structure: {
      layers: [
        {
          layerId: 'layer-base',
          name: 'Base Body',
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
            worldScaleCalibration: {
              status: 'CALIBRATED',
              pixelsPerWorldUnit: 32,
              calibratedBy: 'scale-tech-1',
              calibratedAt: NOW,
            },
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
      providedSockets: [{ socketId: 'cape_back', label: 'Cape Back', positionsByDirection: { S: { x: 0, y: -12 } } }],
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

async function listenApp(app: ReturnType<typeof createStudioServerApp>) {
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Expected TCP address');
  }
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      (app.locals.closeStudioStorage as (() => void) | undefined)?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('M2 Stage 5A–5D Final Integration, Persistence, Save/Restore & API Acceptance', () => {
  it('Stage 5A: executes the full 15-step end-to-end Library, Governance, Packaging & Query workflow using real SQLite + FS adapters', async () => {
    const dir = makeTempDir('rpg-s5a-');
    const ctx = createServicesFromDir(dir);
    try {
      // 1-2. Create asset & store original + derived blobs
      const origBytes = makePngBytes(1, 64);
      const origSha = computeSha256Hex(origBytes);
      const derivedBytes = makePngBytes(2, 72);
      const derivedSha = computeSha256Hex(derivedBytes);

      const hero = buildOriginalHero({
        assetId: 'asset-s5-hero',
        slug: 'hero_ranger',
        versionId: 'ver-orig-1',
        blobSha256: origSha,
      });

      const created = await ctx.workflow.createAssetWithBlobs({
        asset: hero.asset,
        initialVersion: hero.version,
        blobs: [{ bytes: origBytes, mimeType: 'image/png', role: 'ORIGINAL' }],
      });
      expect(created.ok).toBe(true);

      // 3. Retrieve asset & verify original blob read-back
      const fetched1 = await ctx.query.getAssetDetails({ assetId: 'asset-s5-hero' });
      expect(fetched1.ok && fetched1.value?.asset.slug).toBe('hero_ranger');
      const readOrig = await ctx.bundle.blobStore.getBlob(origSha);
      expect(readOrig.ok && Buffer.from(readOrig.value.bytes).equals(Buffer.from(origBytes))).toBe(true);

      // 4-5. Create immutable derived version with derived blob + provenance & verify overwrite rejection
      const derivedVersion: AssetVersion = {
        ...hero.version,
        versionId: 'ver-derived-2',
        semver: '1.1.0',
        versionRelationships: {
          ...hero.version.versionRelationships,
          versionClass: 'CANDIDATE',
          derivationOperation: 'recolor',
          rootOriginalVersionId: 'ver-orig-1',
          parentVersionId: 'ver-orig-1',
          sourceBlobSha256: derivedSha,
          createdAt: '2026-12-11T02:46:00.000Z',
        },
        structure: {
          ...hero.version.structure,
          layers: [
            {
              ...hero.version.structure.layers[0],
              sourceProvenance: {
                rootOriginalVersionId: 'ver-orig-1',
                parentVersionId: 'ver-orig-1',
                derivationOperation: 'recolor',
                sourceBlobSha256: derivedSha,
                restoredFromVersionId: null,
              },
            },
          ],
        },
        records: {
          ...hero.version.records,
          editorialApproval: {
            status: 'PENDING',
            versionId: 'ver-derived-2',
            reviewerId: null,
            decidedAt: null,
            policyVersion: null,
            decisionHistory: [],
          },
        },
      };

      const appended = await ctx.workflow.appendAssetVersion({
        assetId: 'asset-s5-hero',
        version: derivedVersion,
        blobs: [{ bytes: derivedBytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
        setAsPreferred: true,
        supersedePreviousVersionId: 'ver-orig-1',
      });
      expect(appended.ok).toBe(true);

      // Verify immutable version cannot be overwritten
      const overwriteAttempt = await ctx.workflow.appendAssetVersion({
        assetId: 'asset-s5-hero',
        version: derivedVersion,
      });
      expect(overwriteAttempt.ok).toBe(false);
      if (!overwriteAttempt.ok) expect(overwriteAttempt.error.code).toBe('IMMUTABLE_VERSION_CONFLICT');

      const prov = await ctx.query.inspectAssetProvenance('asset-s5-hero');
      expect(prov.ok).toBe(true);
      if (prov.ok) {
        const v2Prov = prov.value.versions.find((v) => v.versionId === 'ver-derived-2')!;
        expect(v2Prov.lineageToRoot).toEqual(['ver-derived-2', 'ver-orig-1']);
        expect(v2Prov.missingLinks).toEqual([]);
      }

      // 6. Run technical validation (must leave editorialApproval PENDING)
      const tech = await ctx.workflow.recordTechnicalValidation('asset-s5-hero', 'ver-derived-2', {
        status: 'PASSED',
        assetTechnicalReport: { advisory: false, findings: [] },
        animationQAReport: null,
        validatorVersion: 'qa-2.0.0',
        validatedAt: NOW,
        evidence: { gridVerified: true },
      });
      expect(tech.ok).toBe(true);

      const afterTechVer = await ctx.bundle.repository.getVersion('asset-s5-hero', 'ver-derived-2');
      expect(afterTechVer.ok && afterTechVer.value?.records.editorialApproval.status).toBe('PENDING');

      // 7. Record editorial approval independently
      const edit = await ctx.workflow.decideEditorialApproval({
        assetId: 'asset-s5-hero',
        versionId: 'ver-derived-2',
        decision: 'APPROVE',
        reviewerId: 'art-director-1',
        policyVersion: 'policy-2026.1',
        decidedAt: NOW,
      });
      expect(edit.ok && edit.value.status).toBe('APPROVED');

      // 8. Record runtime compatibility
      const compat = await ctx.workflow.recordRuntimeCompatibility('asset-s5-hero', 'ver-derived-2', {
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        status: 'COMPATIBLE',
        worldScaleCalibrationRequired: true,
        checkedAt: NOW,
        verifierIdOrTool: 'compat-checker-2',
        evidence: {},
      });
      expect(compat.ok).toBe(true);

      // 9. Perform asset export verification
      const assetExportVer = await ctx.workflow.verifyAndRecordAssetExport({
        assetId: 'asset-s5-hero',
        versionId: 'ver-derived-2',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
        targetRequiresWorldScale: true,
        verifierIdOrTool: 'asset-verifier-1',
        verifiedAt: NOW,
      });
      expect(assetExportVer.ok && assetExportVer.value.status).toBe('PASSED');

      // 10. Evaluate RUNTIME_READY
      const readyRes = await ctx.readiness.evaluateAssetReadiness({
        assetId: 'asset-s5-hero',
        versionId: 'ver-derived-2',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
        targetRequiresWorldScale: true,
      });
      expect(readyRes.ok && readyRes.value.runtimeReady).toBe(true);

      // 11. Create Inspection Package (must be non-deployable and retain provenance)
      const inspPkg = await ctx.exporter.exportInspectionPackage({
        packageId: 'insp-s5-1',
        purpose: 'qa_review',
        includedVersions: [{ assetId: 'asset-s5-hero', versionId: 'ver-derived-2' }],
        createdAt: NOW,
      });
      expect(inspPkg.ok).toBe(true);
      if (inspPkg.ok) {
        expect(inspPkg.value.package.deploymentEligible).toBe(false);
        expect(inspPkg.value.versions[0].versionRelationships.parentVersionId).toBe('ver-orig-1');
      }

      // 12-14. Create Runtime Deployment Package, verify PackageExportVerificationRecord, evaluate PACKAGE_RUNTIME_READY
      const depPkgRes = await ctx.exporter.exportRuntimeDeploymentPackage({
        packageId: 'pkg-s5-runtime-1',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
        includedVersions: [{ assetId: 'asset-s5-hero', versionId: 'ver-derived-2' }],
        targetRequiresWorldScale: true,
        verifierIdOrTool: 'pkg-verifier-1',
        createdAt: NOW,
      });
      expect(depPkgRes.ok).toBe(true);
      if (!depPkgRes.ok) throw depPkgRes.error;

      expect(depPkgRes.value.deploymentPackage.packageExportVerification.status).toBe('PASSED');
      expect(depPkgRes.value.readiness.packageRuntimeReady).toBe(true);

      const persistedPkgReady = await ctx.readiness.evaluatePackageReadiness('pkg-s5-runtime-1', {
        targetRequiresWorldScale: true,
      });
      expect(persistedPkgReady.ok && persistedPkgReady.value.packageRuntimeReady).toBe(true);

      // Runtime descriptor must exclude internal Library fields
      const runtimeDesc = depPkgRes.value.descriptorsByKey['asset-s5-hero:ver-derived-2'];
      expect('versionRelationships' in runtimeDesc).toBe(false);
      expect('records' in runtimeDesc).toBe(false);

      // 15. Retrieve & inspect package and dependencies via service + HTTP API
      const pkgInspect = await ctx.query.inspectPackageDependencies('pkg-s5-runtime-1', {
        targetRequiresWorldScale: true,
      });
      expect(pkgInspect.ok).toBe(true);
      if (pkgInspect.ok) {
        expect(pkgInspect.value.includedCount).toBe(1);
        expect(pkgInspect.value.missingDependencies).toEqual([]);
        expect(pkgInspect.value.unreadyAssets).toEqual([]);
      }

      const app = createStudioServerApp({ studioBundle: ctx.bundle });
      const live = await listenApp(app);
      try {
        const pkgHttp = await fetch(`${live.baseUrl}/api/library/packages/pkg-s5-runtime-1`);
        expect(pkgHttp.status).toBe(200);
        const pkgHttpJson = (await pkgHttp.json()) as {
          ok: boolean;
          package: { packageId: string };
          dependencyInspection: { includedCount: number };
        };
        expect(pkgHttpJson.ok).toBe(true);
        expect(pkgHttpJson.package.packageId).toBe('pkg-s5-runtime-1');
        expect(pkgHttpJson.dependencyInspection.includedCount).toBe(1);
      } finally {
        await live.close();
      }
    } finally {
      ctx.bundle.close();
    }
  });

  it('Stage 5B: maintains persistence & consistency across server restarts, SQLite reopen, backup/recovery, duplicate blobs, tx rollback, and interrupted workflows', async () => {
    const dir = makeTempDir('rpg-s5b-');
    const env = createPersistentEnv(dir);

    const pngOrig = makePngBytes(11, 48);
    const shaOrig = computeSha256Hex(pngOrig);

    // Phase 1: Populate Library + start Server #1 -> verify -> shut down Server #1
    {
      const ctx1 = createServicesFromDir(dir);
      const hero = buildOriginalHero({
        assetId: 'asset-persist-1',
        slug: 'persist_hero',
        versionId: 'ver-p1',
        blobSha256: shaOrig,
      });
      const res = await ctx1.workflow.createAssetWithBlobs({
        asset: hero.asset,
        initialVersion: hero.version,
        blobs: [{ bytes: pngOrig, mimeType: 'image/png', role: 'ORIGINAL' }],
      });
      expect(res.ok).toBe(true);

      // Duplicate blob insertion must deduplicate without overwriting
      const dupBlob = await ctx1.bundle.blobStore.putImmutableBlob({
        bytes: pngOrig,
        mimeType: 'image/png',
        role: 'ORIGINAL',
      });
      expect(dupBlob.ok && dupBlob.value.deduplicated).toBe(true);

      // Protected source blob deletion rejected
      const delProtected = await ctx1.bundle.blobStore.deleteDerivedExportBlob(shaOrig);
      expect(delProtected.ok).toBe(false);
      if (!delProtected.ok) expect(delProtected.error.code).toBe('IMMUTABLE_BLOB_CONFLICT');

      // Failed DB transaction rollback leaves zero partial changes
      const failedTx = await ctx1.bundle.repository.runInTransaction(async (tx) => {
        await tx.updateAssetMetadata('asset-persist-1', {
          slug: 'should_roll_back',
          updatedAt: NOW,
        });
        throw new Error('forced rollback');
      });
      expect(failedTx.ok).toBe(false);
      const afterRb = await ctx1.bundle.repository.getAssetById('asset-persist-1');
      expect(afterRb.ok && afterRb.value?.slug).toBe('persist_hero');

      // Interrupted workflow: DB commit fails after new blob is finalized (duplicate slug collision)
      const orphanBytes = makePngBytes(12, 56);
      const orphanSha = computeSha256Hex(orphanBytes);
      const collidingAsset = buildOriginalHero({
        assetId: 'asset-collide',
        slug: 'persist_hero',
        versionId: 'ver-c1',
        blobSha256: orphanSha,
      });
      const interrupted = await ctx1.bundle.coordinator.commitAssetWithBlobs({
        asset: collidingAsset.asset,
        initialVersion: collidingAsset.version,
        blobs: [{ bytes: orphanBytes, mimeType: 'image/png', role: 'ORIGINAL' }],
      });
      expect(interrupted.ok).toBe(false);

      // Orphaned blob preserved on disk and reported by consistency audit (no missing/corrupted blobs)
      const audit1 = await ctx1.bundle.coordinator.auditConsistency();
      expect(audit1.ok && audit1.value.healthy).toBe(true);
      expect(audit1.ok && audit1.value.missingBlobs).toEqual([]);
      expect(audit1.ok && audit1.value.orphanedBlobs.map((b) => b.sha256)).toContain(orphanSha);

      // Create SQLite backup snapshot
      const backupFile = path.join(dir, 'manual-backup.sqlite');
      await ctx1.bundle.repository.createBackupSnapshot(backupFile);
      expect(fs.existsSync(backupFile)).toBe(true);

      ctx1.bundle.close();
    }

    // Phase 2: Reopen SQLite directly & verify integrity + recovery from backup snapshot
    {
      const reopenedRepo = new SqliteLibraryRepository(env.RPG_LOCAL_SQLITE_PATH, {
        durableAcrossDeployments: true,
      });
      expect(reopenedRepo.getSchemaVersion()).toBe(1);
      expect(reopenedRepo.runIntegrityCheck().ok).toBe(true);
      const loaded = await reopenedRepo.getAssetBySlug('persist_hero');
      expect(loaded.ok && loaded.value?.assetId).toBe('asset-persist-1');
      reopenedRepo.close();

      // Backup snapshot itself is a valid, recoverable SQLite DB
      const backupRepo = new SqliteLibraryRepository(path.join(dir, 'manual-backup.sqlite'), {
        durableAcrossDeployments: true,
      });
      expect(backupRepo.runIntegrityCheck().ok).toBe(true);
      const backupLoaded = await backupRepo.getAssetById('asset-persist-1');
      expect(backupLoaded.ok && backupLoaded.value?.slug).toBe('persist_hero');
      backupRepo.close();
    }

    // Phase 3: Fresh Studio Server startup against the same persistent directory
    const serverApp = createStudioServerApp({ env });
    const live = await listenApp(serverApp);
    try {
      const summaryRes = await fetch(`${live.baseUrl}/api/library/summary`);
      expect(summaryRes.status).toBe(200);
      const summaryJson = (await summaryRes.json()) as {
        ok: boolean;
        summary: { assetCount: number; versionCount: number };
        consistency: { healthy: boolean; missingBlobs: string[] };
      };
      expect(summaryJson.ok).toBe(true);
      expect(summaryJson.summary.assetCount).toBe(1);
      expect(summaryJson.summary.versionCount).toBe(1);
      expect(summaryJson.consistency.healthy).toBe(true);
      expect(summaryJson.consistency.missingBlobs).toEqual([]);

      const assetRes = await fetch(`${live.baseUrl}/api/library/assets/asset-persist-1`);
      expect(assetRes.status).toBe(200);
      const assetJson = (await assetRes.json()) as { ok: boolean; versions: AssetVersion[] };
      expect(assetJson.versions).toHaveLength(1);
    } finally {
      await live.close();
    }
  });

  it('Stage 5C & 5D: verifies full encrypted .rpgsave round-trip (all 5 governance records, packages, blobs) + all frontend API contracts', async () => {
    const srcDir = makeTempDir('rpg-s5c-src-');
    const dstDir = makeTempDir('rpg-s5c-dst-');
    const src = createServicesFromDir(srcDir);
    const dst = createServicesFromDir(dstDir);
    const saveSvc = new SaveArchiveService();

    try {
      // Seed src with 2 versions (original + derived blobs), all 5 governance records, deployment package, and setting
      const origBytes = makePngBytes(41, 64);
      const origSha = computeSha256Hex(origBytes);
      const derivedBytes = makePngBytes(42, 80);
      const derivedSha = computeSha256Hex(derivedBytes);

      const hero = buildOriginalHero({
        assetId: 'asset-save-hero',
        slug: 'save_paladin',
        versionId: 'ver-1',
        blobSha256: origSha,
      });
      await src.workflow.createAssetWithBlobs({
        asset: hero.asset,
        initialVersion: hero.version,
        blobs: [{ bytes: origBytes, mimeType: 'image/png', role: 'ORIGINAL' }],
      });

      const v2: AssetVersion = {
        ...hero.version,
        versionId: 'ver-2',
        semver: '1.1.0',
        versionRelationships: {
          ...hero.version.versionRelationships,
          versionClass: 'CANDIDATE',
          derivationOperation: 'recolor',
          rootOriginalVersionId: 'ver-1',
          parentVersionId: 'ver-1',
          sourceBlobSha256: derivedSha,
          createdAt: '2026-12-11T02:47:00.000Z',
        },
        structure: {
          ...hero.version.structure,
          layers: [
            {
              ...hero.version.structure.layers[0],
              sourceProvenance: {
                rootOriginalVersionId: 'ver-1',
                parentVersionId: 'ver-1',
                derivationOperation: 'recolor',
                sourceBlobSha256: derivedSha,
                restoredFromVersionId: null,
              },
            },
          ],
        },
        records: {
          ...hero.version.records,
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

      await src.workflow.appendAssetVersion({
        assetId: 'asset-save-hero',
        version: v2,
        blobs: [{ bytes: derivedBytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
        setAsPreferred: true,
        supersedePreviousVersionId: 'ver-1',
      });

      await src.workflow.recordTechnicalValidation('asset-save-hero', 'ver-2', {
        status: 'PASSED',
        assetTechnicalReport: { advisory: false, findings: [] },
        animationQAReport: null,
        validatorVersion: 'qa-2.0.0',
        validatedAt: NOW,
        evidence: {},
      });
      await src.workflow.decideEditorialApproval({
        assetId: 'asset-save-hero',
        versionId: 'ver-2',
        decision: 'APPROVE',
        reviewerId: 'reviewer-s5',
        policyVersion: 'policy-2026.1',
        decidedAt: NOW,
      });
      await src.workflow.recordRuntimeCompatibility('asset-save-hero', 'ver-2', {
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        status: 'COMPATIBLE',
        worldScaleCalibrationRequired: true,
        checkedAt: NOW,
        verifierIdOrTool: 'compat-s5',
        evidence: {},
      });
      await src.workflow.verifyAndRecordAssetExport({
        assetId: 'asset-save-hero',
        versionId: 'ver-2',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
        targetRequiresWorldScale: true,
        verifierIdOrTool: 'exp-s5',
        verifiedAt: NOW,
      });
      await src.exporter.exportRuntimeDeploymentPackage({
        packageId: 'pkg-save-1',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
        includedVersions: [{ assetId: 'asset-save-hero', versionId: 'ver-2' }],
        targetRequiresWorldScale: true,
        verifierIdOrTool: 'pkg-exp-s5',
        createdAt: NOW,
      });
      src.bundle.repository.setSetting('workshop.grid', { size: 32, snap: true });

      // Pre-seed dst with an existing asset to prove failed restore preserves it & valid restore checkpoints it
      const existingBytes = makePngBytes(99, 32);
      const existingSha = computeSha256Hex(existingBytes);
      const keep = buildOriginalHero({
        assetId: 'asset-existing',
        slug: 'existing_guard',
        versionId: 'ver-keep',
        blobSha256: existingSha,
      });
      await dst.workflow.createAssetWithBlobs({
        asset: keep.asset,
        initialVersion: keep.version,
        blobs: [{ bytes: existingBytes, mimeType: 'image/png', role: 'ORIGINAL' }],
      });

      const srcApp = createStudioServerApp({ studioBundle: src.bundle });
      const dstApp = createStudioServerApp({ studioBundle: dst.bundle });
      const cappedApp = createStudioServerApp({ studioBundle: dst.bundle, maxUploadArchiveBytes: 256 });

      const liveSrc = await listenApp(srcApp);
      const liveDst = await listenApp(dstApp);
      const liveCapped = await listenApp(cappedApp);

      try {
        // 1. Export .rpgsave via HTTP endpoint
        const password = 'Stage5-Acceptance-Password!';
        const exportResp = await fetch(`${liveSrc.baseUrl}/api/library/save/export`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password }),
        });
        expect(exportResp.status).toBe(200);
        const archiveBytes = new Uint8Array(await exportResp.arrayBuffer());

        // 2-4. Inspect, reject wrong password, reject corrupted archive, reject >limit upload (413)
        const badPassForm = new FormData();
        badPassForm.append('password', 'wrong-pass');
        badPassForm.append('archive', new Blob([Buffer.from(archiveBytes)]), 'backup.rpgsave');
        const badPassRes = await fetch(`${liveDst.baseUrl}/api/library/save/inspect-upload`, {
          method: 'POST',
          body: badPassForm,
        });
        expect(badPassRes.status).toBe(401);

        const corruptedBytes = new Uint8Array(archiveBytes);
        corruptedBytes[corruptedBytes.length - 4] ^= 0xff;
        const corruptForm = new FormData();
        corruptForm.append('password', password);
        corruptForm.append('confirmReplace', 'true');
        corruptForm.append('archive', new Blob([Buffer.from(corruptedBytes)]), 'corrupt.rpgsave');
        const corruptRes = await fetch(`${liveDst.baseUrl}/api/library/save/restore-upload`, {
          method: 'POST',
          body: corruptForm,
        });
        expect(corruptRes.status).toBe(401);

        // Failed restore preserved active dst Library
        const stillExisting = await dst.bundle.repository.getAssetBySlug('existing_guard');
        expect(stillExisting.ok && stillExisting.value?.assetId).toBe('asset-existing');

        // 413 Upload size-limit enforcement
        const capForm = new FormData();
        capForm.append('password', password);
        capForm.append('archive', new Blob([Buffer.from(archiveBytes)]), 'backup.rpgsave');
        const capRes = await fetch(`${liveCapped.baseUrl}/api/library/save/inspect-upload`, {
          method: 'POST',
          body: capForm,
        });
        expect(capRes.status).toBe(413);

        // Valid multipart inspect-upload
        const inspectForm = new FormData();
        inspectForm.append('password', password);
        inspectForm.append('archive', new Blob([Buffer.from(archiveBytes)]), 'backup.rpgsave');
        const inspectRes = await fetch(`${liveDst.baseUrl}/api/library/save/inspect-upload`, {
          method: 'POST',
          body: inspectForm,
        });
        expect(inspectRes.status).toBe(200);

        // Restore confirmation required (confirmReplace != 'true' fails 400)
        const unconfirmedForm = new FormData();
        unconfirmedForm.append('password', password);
        unconfirmedForm.append('confirmReplace', 'false');
        unconfirmedForm.append('archive', new Blob([Buffer.from(archiveBytes)]), 'backup.rpgsave');
        const unconfirmedRes = await fetch(`${liveDst.baseUrl}/api/library/save/restore-upload`, {
          method: 'POST',
          body: unconfirmedForm,
        });
        expect(unconfirmedRes.status).toBe(400);

        // 5. Confirmed restore into isolated dst Library
        const restoreForm = new FormData();
        restoreForm.append('password', password);
        restoreForm.append('confirmReplace', 'true');
        restoreForm.append('archive', new Blob([Buffer.from(archiveBytes)]), 'backup.rpgsave');
        const restoreRes = await fetch(`${liveDst.baseUrl}/api/library/save/restore-upload`, {
          method: 'POST',
          body: restoreForm,
        });
        expect(restoreRes.status).toBe(200);
        const restoreJson = (await restoreRes.json()) as {
          ok: boolean;
          restore: {
            restoredCounts: {
              assetCount: number;
              versionCount: number;
              blobCount: number;
              deploymentPackageCount: number;
            };
          };
        };
        expect(restoreJson.ok).toBe(true);
        expect(restoreJson.restore.restoredCounts.assetCount).toBe(1);
        expect(restoreJson.restore.restoredCounts.versionCount).toBe(2);
        expect(restoreJson.restore.restoredCounts.blobCount).toBe(2);
        expect(restoreJson.restore.restoredCounts.deploymentPackageCount).toBe(1);

        // 6. Verify restored SQLite records + settings via repository & frontend HTTP API
        expect(dst.bundle.repository.getAllSettings()['workshop.grid']).toEqual({ size: 32, snap: true });
        const listHttp = await fetch(`${liveDst.baseUrl}/api/library/assets?slugContains=paladin`);
        expect(listHttp.status).toBe(200);
        const listJson = (await listHttp.json()) as { ok: boolean; assets: Array<{ assetId: string }> };
        expect(listJson.assets.map((a) => a.assetId)).toEqual(['asset-save-hero']);

        const detailHttp = await fetch(`${liveDst.baseUrl}/api/library/assets/asset-save-hero`);
        expect(detailHttp.status).toBe(200);
        const detailJson = (await detailHttp.json()) as {
          ok: boolean;
          versions: AssetVersion[];
          preferredVersion: AssetVersion;
        };
        expect(detailJson.versions).toHaveLength(2);
        expect(detailJson.preferredVersion.versionId).toBe('ver-2');

        // 7. Verify restored blobs (both original & derived)
        const rOrig = await dst.bundle.blobStore.getBlob(origSha);
        const rDerived = await dst.bundle.blobStore.getBlob(derivedSha);
        expect(rOrig.ok && Buffer.from(rOrig.value.bytes).equals(Buffer.from(origBytes))).toBe(true);
        expect(rDerived.ok && Buffer.from(rDerived.value.bytes).equals(Buffer.from(derivedBytes))).toBe(true);

        // 8. Verify provenance and immutable historical versions
        const dstProv = await dst.query.inspectAssetProvenance('asset-save-hero');
        expect(dstProv.ok).toBe(true);
        if (dstProv.ok) {
          expect(dstProv.value.versions.find((v) => v.versionId === 'ver-1')?.supersededByVersionId).toBe(
            'ver-2',
          );
          expect(dstProv.value.versions.find((v) => v.versionId === 'ver-2')?.lineageToRoot).toEqual([
            'ver-2',
            'ver-1',
          ]);
        }

        // 9. Verify all five governance record types on restored Library
        const ver2 = detailJson.preferredVersion;
        expect(ver2.records.technicalValidation.status).toBe('PASSED');
        expect(ver2.records.editorialApproval.status).toBe('APPROVED');
        expect(ver2.records.runtimeCompatibility[makeTargetKey(TARGET_ID, CONTRACT_VER)]?.status).toBe(
          'COMPATIBLE',
        );
        expect(
          ver2.records.assetExportVerifications[
            makeExportTargetKey(TARGET_ID, CONTRACT_VER, EXPORT_MODE)
          ]?.status,
        ).toBe('PASSED');

        const restoredPkg = await dst.bundle.repository.getDeploymentPackage('pkg-save-1');
        expect(restoredPkg.ok && restoredPkg.value?.packageExportVerification.status).toBe('PASSED');

        // 10. Verify restored readiness data
        const assetReady = await dst.readiness.evaluateAssetReadiness({
          assetId: 'asset-save-hero',
          versionId: 'ver-2',
          targetId: TARGET_ID,
          contractVersion: CONTRACT_VER,
          exportMode: EXPORT_MODE,
          targetRequiresWorldScale: true,
        });
        expect(assetReady.ok && assetReady.value.runtimeReady).toBe(true);

        const pkgReady = await dst.readiness.evaluatePackageReadiness('pkg-save-1', {
          targetRequiresWorldScale: true,
        });
        expect(pkgReady.ok && pkgReady.value.packageRuntimeReady).toBe(true);

        // 11. Verify consistency audit & reference audit pass cleanly
        const auditHttp = await fetch(`${liveDst.baseUrl}/api/library/audit/references`);
        expect(auditHttp.status).toBe(200);
        const auditJson = (await auditHttp.json()) as { ok: boolean; audit: { healthy: boolean } };
        expect(auditJson.audit.healthy).toBe(true);

        // Suppress unused-import warning by exercising saveSvc directly on inspected archive
        const directInspect = await saveSvc.inspectEncryptedSave(archiveBytes, password, dst.bundle.coordinator);
        expect(directInspect.ok && directInspect.value.compatible).toBe(true);
      } finally {
        await liveSrc.close();
        await liveDst.close();
        await liveCapped.close();
      }

      // Ephemeral preview warning verification (Stage 5D)
      const previewApp = createStudioServerApp({
        env: { K_SERVICE: 'rpg-gen2-preview-check' },
      });
      const livePreview = await listenApp(previewApp);
      try {
        const hRes = await fetch(`${livePreview.baseUrl}/api/health`);
        expect(hRes.status).toBe(200);
        const hJson = (await hRes.json()) as {
          storageConfig: { isCloudRunEnvironment: boolean; ephemeralWarning: string | null };
        };
        expect(hJson.storageConfig.isCloudRunEnvironment).toBe(true);
        expect(hJson.storageConfig.ephemeralWarning).toContain('.rpgsave');
      } finally {
        await livePreview.close();
      }
    } finally {
      src.bundle.close();
      dst.bundle.close();
    }
  });
});
