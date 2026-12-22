export type StorageErrorCode =
  | 'BLOB_NOT_FOUND'
  | 'CHECKSUM_MISMATCH'
  | 'IMMUTABLE_BLOB_CONFLICT'
  | 'IMMUTABLE_VERSION_CONFLICT'
  | 'VERSION_ALREADY_SUPERSEDED'
  | 'ASSET_NOT_FOUND'
  | 'VERSION_NOT_FOUND'
  | 'VALIDATION_CONTRACT_ERROR'
  | 'NOT_EDITORIAL_APPROVED'
  | 'RUNTIME_COMPATIBILITY_UNVERIFIED'
  | 'PACKAGE_READINESS_FAILED'
  | 'MISSING_HOSTED_CONFIG'
  | 'EPHEMERAL_STORAGE_FORBIDDEN'
  | 'ADAPTER_NOT_IMPLEMENTED'
  | 'CLOUD_BACKEND_WITHDRAWN'
  | 'TRANSACTION_FAILED'
  | 'STORAGE_UNAVAILABLE'
  | 'PATH_SAFETY_VIOLATION'
  | 'CONSISTENCY_VIOLATION'
  | 'DECRYPTION_FAILED'
  | 'ARCHIVE_CORRUPTED'
  | 'ARCHIVE_UNSUPPORTED_VERSION'
  | 'ARCHIVE_VALIDATION_FAILED'
  | 'RESTORATION_FAILED';

export class StorageError extends Error {
  readonly code: StorageErrorCode;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(
    code: StorageErrorCode,
    message: string,
    options?: {
      retryable?: boolean;
      details?: Record<string, unknown>;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'StorageError';
    this.code = code;
    this.retryable = options?.retryable ?? false;
    this.details = options?.details;
  }
}

export type StorageResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: StorageError };

export function okResult<T>(value: T): StorageResult<T> {
  return { ok: true, value };
}

export function errResult<T>(error: StorageError): StorageResult<T> {
  return { ok: false, error };
}
