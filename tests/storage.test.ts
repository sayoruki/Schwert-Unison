import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import {
  StorageError,
  computeSha256Hex,
  createLocalStorageAdapters,
  hasPngSignature,
  inspectStorageConfigSafely,
  resolveContentAddressedPath,
  resolveStorageConfig,
  verifySha256Integrity,
} from '../src/storage/index.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('M2 Stage 3 Storage Config, SHA-256 Integrity, Adapter Wiring & Server Endpoints', () => {
  it('computes and verifies SHA-256 integrity and PNG headers', () => {
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const digest = computeSha256Hex(pngBytes);

    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(hasPngSignature(pngBytes)).toBe(true);
    expect(hasPngSignature(Uint8Array.from([1, 2, 3]))).toBe(false);

    expect(verifySha256Integrity(pngBytes, digest).valid).toBe(true);

    const tampered = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 2, 3]);
    expect(verifySha256Integrity(tampered, digest).valid).toBe(false);
  });

  it('prevents directory traversal and unsafe hashes in content-addressed path resolution', () => {
    const validHash = '0123456789abcdef'.repeat(4);
    const resolved = resolveContentAddressedPath('/tmp/blob-root', validHash, '.bin');
    expect(resolved).toBe(path.resolve('/tmp/blob-root', '01', `${validHash}.bin`));

    expect(() => resolveContentAddressedPath('/tmp/blob-root', '../etc/passwd', '.bin')).toThrow(
      StorageError,
    );
    expect(() => resolveContentAddressedPath('/tmp/blob-root', validHash, '/../evil')).toThrow(
      StorageError,
    );
  });

  it('resolves valid local-first storage config and initializes real SQLite + LocalFs adapters', async () => {
    const dir = makeTempDir('rpg-stage3-cfg-');
    const config = resolveStorageConfig({
      RPG_EXECUTION_MODE: 'local',
      RPG_STORAGE_BACKEND: 'local_sqlite_fs',
      RPG_LOCAL_SQLITE_PATH: path.join(dir, 'library.db'),
      RPG_LOCAL_BLOB_DIR: path.join(dir, 'blobs'),
      RPG_LOCAL_CHECKPOINTS_DIR: path.join(dir, 'checkpoints'),
    });

    expect(config.executionMode).toBe('local');
    expect(config.storageBackend).toBe('local_sqlite_fs');
    expect(config.durableAcrossDeployments).toBe(true);
    expect(config.ephemeralWarning).toBeNull();

    const bundle = createLocalStorageAdapters(config);
    try {
      const repoHealth = await bundle.repository.healthCheck();
      const blobHealth = await bundle.blobStore.healthCheck();
      expect(repoHealth.ok && repoHealth.value.healthy).toBe(true);
      expect(blobHealth.ok && blobHealth.value.healthy).toBe(true);
    } finally {
      bundle.close();
    }
  });

  it('flags Cloud Run preview environments with explicit ephemeral warning and refuses withdrawn cloud backends', () => {
    const previewConfig = resolveStorageConfig({
      K_SERVICE: 'rpg-gen2-preview',
    });
    expect(previewConfig.executionMode).toBe('preview_ephemeral');
    expect(previewConfig.isCloudRunEnvironment).toBe(true);
    expect(previewConfig.durableAcrossDeployments).toBe(false);
    expect(previewConfig.ephemeralWarning).toContain('.rpgsave');

    // Refuses withdrawn cloud backends without silent fallback
    expect(() =>
      resolveStorageConfig({
        RPG_EXECUTION_MODE: 'hosted',
      }),
    ).toThrowError(
      expect.objectContaining({
        code: 'CLOUD_BACKEND_WITHDRAWN',
      }),
    );

    expect(() =>
      resolveStorageConfig({
        RPG_STORAGE_BACKEND: 'hosted_cloudsql_gcs',
      }),
    ).toThrowError(
      expect.objectContaining({
        code: 'CLOUD_BACKEND_WITHDRAWN',
      }),
    );

    // Refuses ephemeral Cloud Run when durable storage is strictly required
    expect(() =>
      resolveStorageConfig({
        K_SERVICE: 'rpg-gen2-preview',
        RPG_REQUIRE_DURABLE_STORAGE: 'true',
      }),
    ).toThrowError(
      expect.objectContaining({
        code: 'EPHEMERAL_STORAGE_FORBIDDEN',
      }),
    );

    const safeDiag = inspectStorageConfigSafely({
      K_SERVICE: 'rpg-gen2-preview',
      RPG_REQUIRE_DURABLE_STORAGE: 'true',
    });
    expect(safeDiag.valid).toBe(false);
    expect(safeDiag.errorCode).toBe('EPHEMERAL_STORAGE_FORBIDDEN');
  });

  it('serves /api/health, /api/library/summary, and fails closed on invalid config', async () => {
    const dir = makeTempDir('rpg-stage3-srv-');
    const app = createStudioServerApp({
      env: {
        RPG_EXECUTION_MODE: 'local',
        RPG_STORAGE_BACKEND: 'local_sqlite_fs',
        RPG_LOCAL_SQLITE_PATH: path.join(dir, 'library.db'),
        RPG_LOCAL_BLOB_DIR: path.join(dir, 'blobs'),
        RPG_LOCAL_CHECKPOINTS_DIR: path.join(dir, 'checkpoints'),
      },
    });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected TCP server address');
      }
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as {
        ok: boolean;
        milestone: string;
        storageConfig: { valid: boolean; executionMode: string; durableAcrossDeployments: boolean };
      };
      expect(healthBody.ok).toBe(true);
      expect(healthBody.milestone).toBe('M2-Stage-4');
      expect(healthBody.storageConfig.valid).toBe(true);
      expect(healthBody.storageConfig.executionMode).toBe('local');
      expect(healthBody.storageConfig.durableAcrossDeployments).toBe(true);

      const summaryRes = await fetch(`${baseUrl}/api/library/summary`);
      expect(summaryRes.status).toBe(200);
      const summaryBody = (await summaryRes.json()) as {
        ok: boolean;
        summary: { assetCount: number; schemaVersion: number };
        consistency: { healthy: boolean };
      };
      expect(summaryBody.ok).toBe(true);
      expect(summaryBody.summary.assetCount).toBe(0);
      expect(summaryBody.summary.schemaVersion).toBe(1);
      expect(summaryBody.consistency.healthy).toBe(true);
    } finally {
      (app.locals.closeStudioStorage as (() => void) | undefined)?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // Withdrawn cloud config fails closed on /api/library/summary (503)
    const badApp = createStudioServerApp({
      env: {
        RPG_STORAGE_BACKEND: 'hosted_cloudsql_gcs',
      },
    });
    const badServer = await new Promise<ReturnType<typeof badApp.listen>>((resolve) => {
      const s = badApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = badServer.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/library/summary`);
      expect(res.status).toBe(503);
      const body = (await res.json()) as { ok: boolean; error: { code: string } };
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe('CLOUD_BACKEND_WITHDRAWN');
    } finally {
      (badApp.locals.closeStudioStorage as (() => void) | undefined)?.();
      await new Promise<void>((resolve) => badServer.close(() => resolve()));
    }
  });
});
