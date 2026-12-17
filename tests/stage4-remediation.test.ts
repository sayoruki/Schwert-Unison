import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type AssetVersion,
  type RuntimeDeploymentPackage,
  type UniversalAsset,
} from '../src/contracts/index.ts';
import {
  LibraryWorkflowService,
  PackageExportService,
  ReadinessService,
} from '../src/library/index.ts';
import {
  RPG_SAVE_APP_ID,
  RPG_SAVE_MAGIC,
  SCRYPT_MAXMEM,
  SaveArchiveHeaderSchema,
  SaveArchiveService,
  assertValidScryptParams,
  computeSha256Hex,
  createLocalStorageAdapters,
  estimateScryptMemoryBytes,
  parseMultipartArchiveUpload,
  resolveStorageConfig,
} from '../src/storage/index.ts';

const NOW = '2026-12-11T02:30:00.000Z';
const TARGET_ID = 'phaser-2d-v1';
const CONTRACT_VER = '1.0.0';
const EXPORT_MODE = 'canonical_frames' as const;

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makePngBytes(tag: number, totalBytes = 24): Uint8Array {
  const buf = Buffer.alloc(Math.max(16, totalBytes), tag);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  return new Uint8Array(buf);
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
  return { dir, config, bundle, workflow, readiness, exporter };
}

function buildCalibratedAsset(
  assetId: string,
  slug: string,
  versionId: string,
  blobSha256: string,
): { asset: UniversalAsset; version: AssetVersion } {
  const asset: UniversalAsset = {
    assetId,
    slug,
    assetKind: 'monster',
    logicalCategory: 'creature',
    currentPreferredVersionId: versionId,
    tags: ['remediation', 'test'],
    createdAt: NOW,
    updatedAt: NOW,
  };
  const version: AssetVersion = {
    assetId,
    versionId,
    semver: '1.0.0',
    alphaProfile: 'binary_pixel_art',
    versionRelationships: {
      versionClass: 'ORIGINAL',
      derivationOperation: 'upload',
      rootOriginalVersionId: versionId,
      parentVersionId: null,
      restoredFromVersionId: null,
      supersededByVersionId: null,
      compositeSourceRefs: [],
      sourceFileOriginalName: `${slug}.png`,
      sourceBlobSha256: blobSha256,
      authorId: 'auditor-1',
      createdAt: NOW,
      originalityAttestation: true,
    },
    metrics: {
      originalSourceDimensions: { width: 64, height: 64 },
      logicalPixelGridDimensions: { width: 64, height: 64 },
      gridScaleOrTransform: null,
      normalizationStatus: 'VERIFIED_LOGICAL_GRID',
      worldScaleCalibration: {
        status: 'CALIBRATED',
        pixelsPerWorldUnit: 32,
        calibratedBy: 'auditor-1',
        calibratedAt: NOW,
      },
      defaultPivot: { x: 32, y: 56 },
      collisionFootprint: { shape: 'circle', offsetX: 0, offsetY: 0, radius: 12 },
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
            originalSourceDimensions: { width: 64, height: 64 },
            logicalPixelGridDimensions: { width: 64, height: 64 },
            gridScaleOrTransform: null,
            normalizationStatus: 'VERIFIED_LOGICAL_GRID',
            worldScaleCalibration: {
              status: 'CALIBRATED',
              pixelsPerWorldUnit: 32,
              calibratedBy: 'auditor-1',
              calibratedAt: NOW,
            },
            localOrigin: { x: 32, y: 56 },
            localGroundBaselineY: 56,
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
            rootOriginalVersionId: versionId,
            parentVersionId: null,
            derivationOperation: 'upload',
            sourceBlobSha256: blobSha256,
            restoredFromVersionId: null,
          },
        },
      ],
      directionScheme: '4_dir',
      directions: {},
      animationSet: null,
    },
    attachments: { providedSockets: [], targetSocketId: null, proportionProfiles: {} },
    records: {
      technicalValidation: {
        status: 'PASSED',
        assetTechnicalReport: { advisory: false, findings: [] },
        animationQAReport: null,
        validatorVersion: 'qa-2.0.0',
        validatedAt: NOW,
        evidence: {},
      },
      editorialApproval: {
        status: 'APPROVED',
        versionId,
        reviewerId: 'rev-1',
        decidedAt: NOW,
        policyVersion: 'policy-1',
        decisionHistory: [
          {
            decision: 'APPROVE',
            reviewerId: 'rev-1',
            decidedAt: NOW,
            policyVersion: 'policy-1',
          },
        ],
      },
      runtimeCompatibility: {
        [`${TARGET_ID}@${CONTRACT_VER}`]: {
          targetId: TARGET_ID,
          contractVersion: CONTRACT_VER,
          status: 'COMPATIBLE',
          worldScaleCalibrationRequired: true,
          checkedAt: NOW,
          verifierIdOrTool: 'compat-1',
          evidence: {},
        },
      },
      assetExportVerifications: {},
    },
  };
  return { asset, version };
}

class MockBackpressureWriteStream extends EventEmitter {
  readonly chunks: Buffer[] = [];
  readonly maxObservedErrorListeners = { count: 0 };
  readonly maxObservedDrainListeners = { count: 0 };
  destroyed = false;
  closed = false;
  private writeCallCount = 0;
  private readonly failAtWrite?: number;

  constructor(private readonly filePath: string, options?: { failAtWrite?: number }) {
    super();
    this.failAtWrite = options?.failAtWrite;
  }

  write(chunk: Buffer): boolean {
    this.writeCallCount += 1;
    this.maxObservedErrorListeners.count = Math.max(
      this.maxObservedErrorListeners.count,
      this.listenerCount('error'),
    );
    this.maxObservedDrainListeners.count = Math.max(
      this.maxObservedDrainListeners.count,
      this.listenerCount('drain'),
    );

    if (this.failAtWrite && this.writeCallCount >= this.failAtWrite) {
      queueMicrotask(() => {
        this.emit('error', new Error('Simulated disk write failure'));
      });
      return false;
    }

    this.chunks.push(Buffer.from(chunk));
    fs.appendFileSync(this.filePath, chunk);
    // Force backpressure on every single write call
    queueMicrotask(() => {
      this.emit('drain');
    });
    return false;
  }

  end(): this {
    this.closed = true;
    queueMicrotask(() => {
      this.emit('finish');
    });
    return this;
  }

  destroy(): this {
    this.destroyed = true;
    this.closed = true;
    return this;
  }
}

function buildMultipartStreamRequest(parts: {
  boundary: string;
  password: string;
  fileBuffer: Buffer;
  chunkSize?: number;
}): IncomingMessage {
  const { boundary, password, fileBuffer, chunkSize = 1024 } = parts;
  const prefix = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="password"\r\n\r\n` +
      `${password}\r\n` +
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="archive"; filename="upload.rpgsave"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
    'utf8',
  );
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const fullPayload = Buffer.concat([prefix, fileBuffer, suffix]);

  let offset = 0;
  const readable = new Readable({
    read() {
      if (offset >= fullPayload.byteLength) {
        this.push(null);
        return;
      }
      const slice = fullPayload.subarray(offset, offset + chunkSize);
      offset += slice.byteLength;
      this.push(slice);
    },
  }) as unknown as IncomingMessage;

  readable.headers = {
    'content-type': `multipart/form-data; boundary=${boundary}`,
  };
  return readable;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('M2 Stage 4 Targeted Remediation Regression Tests', () => {
  it('Defect #1: rejects tampered checksumsFileSha256, descriptorSha256, unexpected media entries, and incorrect media byte lengths while passing valid packages', async () => {
    const { bundle, workflow, readiness, exporter } = createBundle('rpg-rem-pkg-');
    try {
      const pngPrimary = makePngBytes(11, 64);
      const shaPrimary = computeSha256Hex(pngPrimary);
      const primary = buildCalibratedAsset('asset-primary', 'hero_base', 'ver-p1', shaPrimary);
      const createPrimary = await workflow.createAssetWithBlobs({
        asset: primary.asset,
        initialVersion: primary.version,
        blobs: [{ bytes: pngPrimary, mimeType: 'image/png', role: 'ORIGINAL' }],
      });
      expect(createPrimary.ok).toBe(true);

      const exportVer = await workflow.verifyAndRecordAssetExport({
        assetId: 'asset-primary',
        versionId: 'ver-p1',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
        targetRequiresWorldScale: true,
        verifierIdOrTool: 'remediation-test',
        verifiedAt: NOW,
      });
      expect(exportVer.ok && exportVer.value.status === 'PASSED').toBe(true);

      // Put a second real valid blob in IBlobStore so an unexpected mediaFiles entry points to a real blob on disk
      const pngExtra = makePngBytes(22, 48);
      const putExtra = await bundle.blobStore.putImmutableBlob({
        bytes: pngExtra,
        mimeType: 'image/png',
        role: 'ORIGINAL',
      });
      expect(putExtra.ok).toBe(true);
      if (!putExtra.ok) throw putExtra.error;
      const shaExtra = putExtra.value.sha256;

      const exported = await exporter.exportRuntimeDeploymentPackage({
        packageId: 'pkg-rem-1',
        targetId: TARGET_ID,
        contractVersion: CONTRACT_VER,
        exportMode: EXPORT_MODE,
        includedVersions: [{ assetId: 'asset-primary', versionId: 'ver-p1' }],
        targetRequiresWorldScale: true,
        verifierIdOrTool: 'pkg-exporter',
        createdAt: NOW,
      });
      expect(exported.ok).toBe(true);
      if (!exported.ok) throw exported.error;
      const validPkg = exported.value.deploymentPackage;

      // 5. Valid unchanged package passes
      const validRes = await readiness.evaluatePackageReadiness('pkg-rem-1', {
        targetRequiresWorldScale: true,
      });
      expect(validRes.ok && validRes.value.packageRuntimeReady).toBe(true);

      // 1. Modified checksumsFileSha256 fails PACKAGE_RUNTIME_READY
      const tamperedChecksumsPkg: RuntimeDeploymentPackage = {
        ...validPkg,
        manifest: {
          ...validPkg.manifest,
          checksumsFileSha256: '0'.repeat(64),
        },
      };
      const r1 = await readiness.evaluatePackageObject(tamperedChecksumsPkg, {
        targetRequiresWorldScale: true,
      });
      expect(r1.ok).toBe(true);
      if (r1.ok) {
        expect(r1.value.packageRuntimeReady).toBe(false);
        expect(r1.value.reasons.some((msg) => msg.includes('checksumsFileSha256 mismatch'))).toBe(true);
      }

      // 2. Modified descriptorSha256 fails PACKAGE_RUNTIME_READY
      const tamperedDescriptorPkg: RuntimeDeploymentPackage = {
        ...validPkg,
        manifest: {
          ...validPkg.manifest,
          assets: [
            {
              ...validPkg.manifest.assets[0],
              descriptorSha256: 'f'.repeat(64),
            },
          ],
        },
      };
      const r2 = await readiness.evaluatePackageObject(tamperedDescriptorPkg, {
        targetRequiresWorldScale: true,
      });
      expect(r2.ok).toBe(true);
      if (r2.ok) {
        expect(r2.value.packageRuntimeReady).toBe(false);
        expect(r2.value.reasons.some((msg) => msg.includes('Descriptor SHA-256 mismatch'))).toBe(true);
      }

      // 3. Unexpected media-file entry (pointing to a real valid blob on disk) fails PACKAGE_RUNTIME_READY
      const unexpectedMediaPkg: RuntimeDeploymentPackage = {
        ...validPkg,
        manifest: {
          ...validPkg.manifest,
          assets: [
            {
              ...validPkg.manifest.assets[0],
              mediaFiles: [
                ...validPkg.manifest.assets[0].mediaFiles,
                {
                  relativePath: `assets/asset-primary/ver-p1/media/${shaExtra}.png`,
                  sha256: shaExtra,
                  byteLength: pngExtra.byteLength,
                },
              ],
            },
          ],
        },
      };
      const r3 = await readiness.evaluatePackageObject(unexpectedMediaPkg, {
        targetRequiresWorldScale: true,
      });
      expect(r3.ok).toBe(true);
      if (r3.ok) {
        expect(r3.value.packageRuntimeReady).toBe(false);
        expect(r3.value.reasons.some((msg) => msg.includes('Unexpected media file'))).toBe(true);
      }

      // 4. Incorrect media byte length fails PACKAGE_RUNTIME_READY
      const wrongByteLengthPkg: RuntimeDeploymentPackage = {
        ...validPkg,
        manifest: {
          ...validPkg.manifest,
          assets: [
            {
              ...validPkg.manifest.assets[0],
              mediaFiles: [
                {
                  ...validPkg.manifest.assets[0].mediaFiles[0],
                  byteLength: pngPrimary.byteLength + 123,
                },
              ],
            },
          ],
        },
      };
      const r4 = await readiness.evaluatePackageObject(wrongByteLengthPkg, {
        targetRequiresWorldScale: true,
      });
      expect(r4.ok).toBe(true);
      if (r4.ok) {
        expect(r4.value.packageRuntimeReady).toBe(false);
        expect(r4.value.reasons.some((msg) => msg.includes('byteLength mismatch'))).toBe(true);
      }
    } finally {
      bundle.close();
    }
  });

  it('Defect #2: detaches WriteStream drain/error listeners across repeated backpressure without MaxListenersExceededWarning and cleans temp files on failure', async () => {
    const warnings: Error[] = [];
    const onWarning = (w: Error) => warnings.push(w);
    process.on('warning', onWarning);

    try {
      // 1-4: 45 forced backpressure chunks
      const payload = crypto.randomBytes(45 * 1024);
      const expectedSha = computeSha256Hex(payload);
      let capturedStream: MockBackpressureWriteStream | null = null;

      const req = buildMultipartStreamRequest({
        boundary: 'remediation-bp-boundary',
        password: 'pw',
        fileBuffer: payload,
        chunkSize: 1024,
      });

      const parsed = await parseMultipartArchiveUpload(req, {
        createWriteStream: (filePath) => {
          capturedStream = new MockBackpressureWriteStream(filePath);
          return capturedStream as unknown as fs.WriteStream;
        },
      });

      try {
        expect(capturedStream).not.toBeNull();
        // Persistent error listener (1) + active drain error listener (1) <= 2 at all times
        expect(capturedStream!.maxObservedErrorListeners.count).toBeLessThanOrEqual(2);
        expect(capturedStream!.maxObservedDrainListeners.count).toBeLessThanOrEqual(1);
        expect(capturedStream!.listenerCount('error')).toBe(0);
        expect(capturedStream!.listenerCount('drain')).toBe(0);
        expect(warnings.filter((w) => w.name === 'MaxListenersExceededWarning')).toHaveLength(0);

        expect(parsed.archiveFilePath).not.toBeNull();
        const writtenBytes = fs.readFileSync(parsed.archiveFilePath!);
        expect(computeSha256Hex(writtenBytes)).toBe(expectedSha);
        expect(parsed.archiveByteLength).toBe(payload.byteLength);
      } finally {
        const tempDir = parsed.archiveFilePath ? path.dirname(parsed.archiveFilePath) : null;
        parsed.cleanup();
        if (tempDir) {
          expect(fs.existsSync(tempDir)).toBe(false);
        }
      }

      // 5-6: Simulated write stream error rejects cleanly and cleans temp directory
      const tmpBefore = new Set(
        fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('rpg-upload-stream-')),
      );
      const errReq = buildMultipartStreamRequest({
        boundary: 'remediation-err-boundary',
        password: 'pw',
        fileBuffer: crypto.randomBytes(16 * 1024),
        chunkSize: 1024,
      });
      let errStream: MockBackpressureWriteStream | null = null;

      await expect(
        parseMultipartArchiveUpload(errReq, {
          createWriteStream: (filePath) => {
            errStream = new MockBackpressureWriteStream(filePath, { failAtWrite: 5 });
            return errStream as unknown as fs.WriteStream;
          },
        }),
      ).rejects.toThrow('Simulated disk write failure');

      expect(errStream!.destroyed).toBe(true);
      expect(errStream!.listenerCount('error')).toBe(0);
      expect(errStream!.listenerCount('drain')).toBe(0);

      const tmpAfter = fs
        .readdirSync(os.tmpdir())
        .filter((n) => n.startsWith('rpg-upload-stream-') && !tmpBefore.has(n));
      expect(tmpAfter).toHaveLength(0);
    } finally {
      process.off('warning', onWarning);
    }
  });

  it('Defect #3: validates scrypt power-of-two N, r/p bounds, keyLen, and SCRYPT_MAXMEM before calling crypto.scrypt while preserving v1 archive compatibility', async () => {
    const src = createBundle('rpg-rem-kdf-src-');
    const dst = createBundle('rpg-rem-kdf-dst-');
    const saveSvc = new SaveArchiveService();

    try {
      const png = makePngBytes(77, 48);
      const sha = computeSha256Hex(png);
      const fixture = buildCalibratedAsset('asset-kdf-1', 'kdf_slime', 'ver-kdf-1', sha);
      const createRes = await src.workflow.createAssetWithBlobs({
        asset: fixture.asset,
        initialVersion: fixture.version,
        blobs: [{ bytes: png, mimeType: 'image/png', role: 'ORIGINAL' }],
      });
      expect(createRes.ok).toBe(true);

      const pass = 'Kdf-Remediation-Pass-2026!';
      const exp = await saveSvc.exportEncryptedSave(src.bundle.coordinator, pass);
      expect(exp.ok).toBe(true);
      if (!exp.ok) throw exp.error;

      // 1. Valid existing parameters pass schema + memory estimator
      expect(SaveArchiveHeaderSchema.safeParse(exp.value.header).success).toBe(true);
      expect(estimateScryptMemoryBytes(16384, 8, 1)).toBeLessThanOrEqual(SCRYPT_MAXMEM);
      expect(() => assertValidScryptParams(exp.value.header.kdf)).not.toThrow();

      // Helper to rewrite outer header KDF without changing ciphertext
      const rewriteHeader = (mutator: (hdr: Record<string, unknown>) => void): Uint8Array => {
        const buf = Buffer.from(exp.value.archiveBytes);
        const hLen = buf.readUInt32BE(RPG_SAVE_MAGIC.byteLength);
        const hdr = JSON.parse(
          buf.subarray(RPG_SAVE_MAGIC.byteLength + 4, RPG_SAVE_MAGIC.byteLength + 4 + hLen).toString('utf8'),
        ) as Record<string, unknown>;
        mutator(hdr);
        const hBuf = Buffer.from(JSON.stringify(hdr), 'utf8');
        const lenBuf = Buffer.allocUnsafe(4);
        lenBuf.writeUInt32BE(hBuf.byteLength, 0);
        return new Uint8Array(
          Buffer.concat([
            RPG_SAVE_MAGIC,
            lenBuf,
            hBuf,
            buf.subarray(RPG_SAVE_MAGIC.byteLength + 4 + hLen),
          ]),
        );
      };

      const invalidCases: Array<{
        label: string;
        mutate: (kdf: Record<string, unknown>) => void;
      }> = [
        { label: 'non-power-of-two N (16385)', mutate: (k) => { k.N = 16385; } },
        { label: 'N below min (8192)', mutate: (k) => { k.N = 8192; } },
        { label: 'N above max (2097152)', mutate: (k) => { k.N = 2097152; } },
        { label: 'r below min (0)', mutate: (k) => { k.r = 0; } },
        { label: 'excessive r (33)', mutate: (k) => { k.r = 33; } },
        { label: 'p below min (0)', mutate: (k) => { k.p = 0; } },
        { label: 'excessive p (17)', mutate: (k) => { k.p = 17; } },
        { label: 'memory limit N=65536 r=8', mutate: (k) => { k.N = 65536; k.r = 8; k.p = 1; } },
        { label: 'memory limit N=1048576 r=32', mutate: (k) => { k.N = 1048576; k.r = 32; k.p = 1; } },
        { label: 'invalid keyLen (16)', mutate: (k) => { k.keyLen = 16; } },
      ];

      // Ensure crypto.scrypt is NEVER invoked for any invalid/excessive KDF parameters
      const scryptSpy = vi.spyOn(crypto, 'scrypt');

      for (const testCase of invalidCases) {
        const archive = rewriteHeader((hdr) => {
          testCase.mutate(hdr.kdf as Record<string, unknown>);
        });
        const inspectRes = await saveSvc.inspectEncryptedSave(archive, pass);
        expect(inspectRes.ok, `${testCase.label} should fail inspect`).toBe(false);

        const hdrParsed = SaveArchiveHeaderSchema.safeParse({
          ...exp.value.header,
          appId: RPG_SAVE_APP_ID,
          kdf: (() => {
            const copy = { ...exp.value.header.kdf } as Record<string, unknown>;
            testCase.mutate(copy);
            return copy;
          })(),
        });
        expect(hdrParsed.success, `${testCase.label} should fail schema`).toBe(false);
      }

      expect(scryptSpy).not.toHaveBeenCalled();
      scryptSpy.mockRestore();

      // 7. Valid v1 archive still inspects & restores cleanly
      const validInspect = await saveSvc.inspectEncryptedSave(
        exp.value.archiveBytes,
        pass,
        dst.bundle.coordinator,
      );
      expect(validInspect.ok).toBe(true);

      const validRestore = await saveSvc.restoreFromEncryptedSave(
        dst.bundle.coordinator,
        exp.value.archiveBytes,
        pass,
        { checkpointsDir: dst.config.local.checkpointsDir },
      );
      expect(validRestore.ok).toBe(true);
      if (validRestore.ok) {
        expect(validRestore.value.consistency.healthy).toBe(true);
      }
      const restoredAsset = await dst.bundle.repository.getAssetBySlug('kdf_slime');
      expect(restoredAsset.ok && restoredAsset.value?.assetId).toBe('asset-kdf-1');
    } finally {
      src.bundle.close();
      dst.bundle.close();
    }
  });
});
