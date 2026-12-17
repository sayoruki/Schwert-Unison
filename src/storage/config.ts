import { z } from 'zod';
import { StorageError } from './errors.ts';

/**
 * Validated local-first storage configuration for Generation 2 (M2 Stage 3).
 * - Normal operation uses local SQLite + content-addressed filesystem storage.
 * - Cloud SQL and Google Cloud Storage approval was explicitly withdrawn;
 *   never silently fall back to ephemeral storage after an explicit config error.
 * - Cloud Run preview environments are explicitly flagged as ephemeral so users
 *   are warned to export encrypted `.rpgsave` archives.
 */

export const ExecutionModeSchema = z.enum(['local', 'preview_ephemeral']);

export const StorageBackendSchema = z.enum(['local_sqlite_fs']);

export const LocalStorageConfigSchema = z.object({
  sqlitePath: z.string().trim().min(1),
  blobRootDir: z.string().trim().min(1),
  checkpointsDir: z.string().trim().min(1),
});

export const StorageConfigSchema = z.object({
  executionMode: ExecutionModeSchema,
  storageBackend: StorageBackendSchema,
  isCloudRunEnvironment: z.boolean(),
  durableAcrossDeployments: z.boolean(),
  ephemeralWarning: z.string().nullable(),
  local: LocalStorageConfigSchema,
});

export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;
export type StorageBackend = z.infer<typeof StorageBackendSchema>;
export type StorageConfig = z.infer<typeof StorageConfigSchema>;

export interface StorageConfigDiagnostic {
  valid: boolean;
  executionMode: ExecutionMode;
  storageBackend: string;
  isCloudRunEnvironment: boolean;
  durableAcrossDeployments: boolean;
  ephemeralWarning: string | null;
  errorCode?: string;
  errorMessage?: string;
}

const CLOUD_RUN_EPHEMERAL_WARNING =
  'Hosted Cloud Run preview uses an ephemeral container filesystem. Local SQLite and blobs will not survive container resets or redeployments; export an encrypted .rpgsave backup before leaving or resetting the environment.';

export function resolveStorageConfig(env: Record<string, string | undefined>): StorageConfig {
  const isCloudRun = Boolean(env.K_SERVICE);
  const rawMode = env.RPG_EXECUTION_MODE?.trim();

  if (rawMode === 'hosted') {
    throw new StorageError(
      'CLOUD_BACKEND_WITHDRAWN',
      'Hosted cloud database/object-storage configuration was withdrawn in Stage 3; refusing silent fallback to ephemeral storage.',
      { details: { rawMode } },
    );
  }
  if (rawMode && rawMode !== 'local' && rawMode !== 'preview_ephemeral') {
    throw new StorageError(
      'VALIDATION_CONTRACT_ERROR',
      `Unsupported RPG_EXECUTION_MODE "${rawMode}"; refusing fallback.`,
      { details: { rawMode } },
    );
  }

  const executionMode: ExecutionMode =
    rawMode === 'preview_ephemeral'
      ? 'preview_ephemeral'
      : rawMode === 'local'
        ? 'local'
        : isCloudRun
          ? 'preview_ephemeral'
          : 'local';

  const rawBackend = env.RPG_STORAGE_BACKEND?.trim();
  if (rawBackend && rawBackend !== 'local_sqlite_fs') {
    const isWithdrawnCloud =
      rawBackend.includes('cloudsql') ||
      rawBackend.includes('gcs') ||
      rawBackend.includes('firestore') ||
      rawBackend.includes('hosted');
    throw new StorageError(
      isWithdrawnCloud ? 'CLOUD_BACKEND_WITHDRAWN' : 'VALIDATION_CONTRACT_ERROR',
      `Storage backend "${rawBackend}" is not enabled (cloud backends withdrawn in Stage 3); refusing silent fallback to local storage.`,
      { details: { rawBackend } },
    );
  }

  const requireDurable = env.RPG_REQUIRE_DURABLE_STORAGE === 'true';
  if (requireDurable && isCloudRun) {
    throw new StorageError(
      'EPHEMERAL_STORAGE_FORBIDDEN',
      'RPG_REQUIRE_DURABLE_STORAGE=true cannot be satisfied on Cloud Run ephemeral container storage.',
      { details: { isCloudRun, executionMode } },
    );
  }

  const durableAcrossDeployments = !isCloudRun && executionMode === 'local';
  const ephemeralWarning = !durableAcrossDeployments ? CLOUD_RUN_EPHEMERAL_WARNING : null;

  return StorageConfigSchema.parse({
    executionMode,
    storageBackend: 'local_sqlite_fs',
    isCloudRunEnvironment: isCloudRun,
    durableAcrossDeployments,
    ephemeralWarning,
    local: {
      sqlitePath: env.RPG_LOCAL_SQLITE_PATH?.trim() || './.local-studio/library.db',
      blobRootDir: env.RPG_LOCAL_BLOB_DIR?.trim() || './.local-studio/blobs',
      checkpointsDir: env.RPG_LOCAL_CHECKPOINTS_DIR?.trim() || './.local-studio/checkpoints',
    },
  });
}

export function inspectStorageConfigSafely(
  env: Record<string, string | undefined>,
): StorageConfigDiagnostic {
  const isCloudRun = Boolean(env.K_SERVICE);
  const rawBackend = env.RPG_STORAGE_BACKEND?.trim() || 'local_sqlite_fs';

  try {
    const resolved = resolveStorageConfig(env);
    return {
      valid: true,
      executionMode: resolved.executionMode,
      storageBackend: resolved.storageBackend,
      isCloudRunEnvironment: resolved.isCloudRunEnvironment,
      durableAcrossDeployments: resolved.durableAcrossDeployments,
      ephemeralWarning: resolved.ephemeralWarning,
    };
  } catch (err) {
    const storageErr = err instanceof StorageError ? err : undefined;
    return {
      valid: false,
      executionMode: isCloudRun ? 'preview_ephemeral' : 'local',
      storageBackend: rawBackend,
      isCloudRunEnvironment: isCloudRun,
      durableAcrossDeployments: false,
      ephemeralWarning: isCloudRun ? CLOUD_RUN_EPHEMERAL_WARNING : null,
      errorCode: storageErr?.code ?? 'VALIDATION_CONTRACT_ERROR',
      errorMessage: err instanceof Error ? err.message : 'Invalid storage configuration',
    };
  }
}
