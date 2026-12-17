import crypto from 'node:crypto';
import path from 'node:path';
import { Sha256HexSchema } from '../contracts/common.ts';
import { StorageError } from './errors.ts';

const PNG_MAGIC = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function computeSha256Hex(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function assertValidSha256Hex(sha256: string): string {
  const parsed = Sha256HexSchema.safeParse(sha256);
  if (!parsed.success) {
    throw new StorageError('PATH_SAFETY_VIOLATION', `Invalid SHA-256 digest: "${sha256}"`, {
      details: { sha256 },
    });
  }
  return parsed.data;
}

export function verifySha256Integrity(bytes: Uint8Array, expectedSha256: string): {
  valid: boolean;
  actualSha256: string;
  expectedSha256: string;
} {
  const normalizedExpected = assertValidSha256Hex(expectedSha256);
  const actualSha256 = computeSha256Hex(bytes);
  return {
    valid: actualSha256 === normalizedExpected,
    actualSha256,
    expectedSha256: normalizedExpected,
  };
}

export function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_MAGIC.byteLength) {
    return false;
  }
  for (let i = 0; i < PNG_MAGIC.byteLength; i += 1) {
    if (bytes[i] !== PNG_MAGIC[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Reads exact pixel width and height directly from a PNG IHDR chunk.
 * Returns null if the byte stream does not carry a valid PNG signature + IHDR chunk.
 */
export function parsePngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (!hasPngSignature(bytes) || bytes.byteLength < 24) {
    return null;
  }
  // Bytes 8..11: chunk length (13 for IHDR); bytes 12..15: 'IHDR'
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdrLength = view.getUint32(8, false);
  const isIhdr =
    bytes[12] === 0x49 && // 'I'
    bytes[13] === 0x48 && // 'H'
    bytes[14] === 0x44 && // 'D'
    bytes[15] === 0x52;   // 'R'
  if (!isIhdr || ihdrLength < 13) {
    return null;
  }
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0 || width > 16384 || height > 16384) {
    return null;
  }
  return { width, height };
}

/**
 * Resolves a sharded content-addressed path strictly from a validated SHA-256 hex digest,
 * preventing directory traversal or user-filename injection.
 */
export function resolveContentAddressedPath(rootDir: string, sha256: string, ext = '.bin'): string {
  const validSha = assertValidSha256Hex(sha256);
  if (!/^\.[a-z0-9]{1,10}$/.test(ext)) {
    throw new StorageError('PATH_SAFETY_VIOLATION', `Unsafe blob extension: "${ext}"`);
  }
  const resolvedRoot = path.resolve(rootDir);
  const shard = validSha.slice(0, 2);
  const candidate = path.resolve(resolvedRoot, shard, `${validSha}${ext}`);

  if (!candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new StorageError(
      'PATH_SAFETY_VIOLATION',
      'Resolved blob path escaped content-addressed root directory',
    );
  }
  return candidate;
}
