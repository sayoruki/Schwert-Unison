import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { StorageError } from '../errors.ts';

export interface ParsedMultipartUpload {
  fields: Record<string, string>;
  archiveFilePath: string | null;
  archiveByteLength: number;
  cleanup: () => void;
}

export interface MultipartStreamOptions {
  maxFileBytes?: number;
  maxFieldBytes?: number;
  maxFields?: number;
  expectedFileFieldName?: string;
  createWriteStream?: (filePath: string) => fs.WriteStream;
}

const DEFAULT_MAX_FILE_BYTES = 200 * 1024 * 1024;
const DEFAULT_MAX_FIELD_BYTES = 4096;
const DEFAULT_MAX_FIELDS = 16;

function extractBoundary(contentTypeHeader: string | undefined): string {
  if (!contentTypeHeader) {
    throw new StorageError('VALIDATION_CONTRACT_ERROR', 'Missing Content-Type header');
  }
  const lower = contentTypeHeader.toLowerCase();
  if (!lower.includes('multipart/form-data')) {
    throw new StorageError(
      'VALIDATION_CONTRACT_ERROR',
      'Expected Content-Type multipart/form-data',
    );
  }
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentTypeHeader);
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary || boundary.length > 200) {
    throw new StorageError('VALIDATION_CONTRACT_ERROR', 'Missing or invalid multipart boundary');
  }
  return boundary;
}

function parsePartHeaders(headerBlock: string): {
  fieldName: string;
  isFile: boolean;
} {
  const lines = headerBlock.split('\r\n');
  let fieldName: string | null = null;
  let isFile = false;

  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (key === 'content-disposition') {
      const nameMatch = /name="([^"]+)"/i.exec(val);
      if (nameMatch?.[1]) {
        fieldName = nameMatch[1];
      }
      if (/filename="/i.test(val)) {
        isFile = true;
      }
    }
  }

  if (!fieldName) {
    throw new StorageError('VALIDATION_CONTRACT_ERROR', 'Multipart part missing field name');
  }
  return { fieldName, isFile };
}

/**
 * Streams a multipart/form-data HTTP request directly to an isolated temp file
 * without buffering the entire archive into JS heap or Base64-encoding it.
 * Enforces strict byte and field limits and guarantees temp cleanup on error.
 */
export async function parseMultipartArchiveUpload(
  req: IncomingMessage,
  options?: MultipartStreamOptions,
): Promise<ParsedMultipartUpload> {
  const maxFileBytes = options?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxFieldBytes = options?.maxFieldBytes ?? DEFAULT_MAX_FIELD_BYTES;
  const maxFields = options?.maxFields ?? DEFAULT_MAX_FIELDS;
  const expectedFileField = options?.expectedFileFieldName ?? 'archive';
  const writeStreamFactory =
    options?.createWriteStream ??
    ((filePath: string) => fs.createWriteStream(filePath, { flags: 'wx', mode: 0o600 }));

  const boundary = extractBoundary(req.headers['content-type']);
  const firstBoundary = Buffer.from(`--${boundary}`, 'latin1');
  const nextBoundary = Buffer.from(`\r\n--${boundary}`, 'latin1');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-upload-stream-'));
  const targetArchivePath = path.join(tempDir, `upload-${crypto.randomUUID()}.rpgsave`);
  const cleanup = () => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  };

  let fileStream: fs.WriteStream | null = null;
  let streamFatalError: Error | null = null;
  let onPersistentStreamError: ((err: Error) => void) | null = null;
  let archiveWritten = false;
  let archiveByteLength = 0;
  const fields: Record<string, string> = {};
  let fieldCount = 0;

  let buffer: Buffer = Buffer.alloc(0);
  let state: 'preamble' | 'headers' | 'body' | 'done' = 'preamble';
  let currentPart: { fieldName: string; isFile: boolean; textChunks: Buffer[]; textBytes: number } | null =
    null;

  const detachPersistentError = (stream: fs.WriteStream) => {
    if (onPersistentStreamError) {
      stream.off('error', onPersistentStreamError);
      onPersistentStreamError = null;
    }
  };

  const closeFileStream = async (): Promise<void> => {
    if (!fileStream) return;
    const streamToClose = fileStream;
    fileStream = null;
    if (streamFatalError || streamToClose.destroyed || streamToClose.closed) {
      detachPersistentError(streamToClose);
      streamToClose.destroy();
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        streamToClose.off('finish', onFinish);
        detachPersistentError(streamToClose);
        reject(err);
      };
      const onFinish = () => {
        streamToClose.off('error', onError);
        detachPersistentError(streamToClose);
        resolve();
      };
      streamToClose.once('error', onError);
      streamToClose.once('finish', onFinish);
      streamToClose.end();
    });
  };

  const writeFileChunk = async (chunk: Buffer): Promise<void> => {
    if (chunk.byteLength === 0) return;
    archiveByteLength += chunk.byteLength;
    if (archiveByteLength > maxFileBytes) {
      throw new StorageError(
        'ARCHIVE_VALIDATION_FAILED',
        `Uploaded archive exceeds maximum allowed streaming size of ${maxFileBytes} bytes`,
        { details: { statusCode: 413, maxFileBytes } },
      );
    }
    if (!fileStream) {
      const created = writeStreamFactory(targetArchivePath);
      onPersistentStreamError = (err: Error) => {
        streamFatalError = err;
      };
      created.on('error', onPersistentStreamError);
      fileStream = created;
      archiveWritten = true;
    }
    const stream = fileStream;
    if (streamFatalError) {
      throw streamFatalError;
    }
    if (!stream.write(chunk)) {
      if (streamFatalError) {
        throw streamFatalError;
      }
      await new Promise<void>((resolve, reject) => {
        const onDrain = () => {
          stream.off('error', onError);
          stream.off('close', onClose);
          resolve();
        };
        const onError = (err: Error) => {
          stream.off('drain', onDrain);
          stream.off('close', onClose);
          reject(err);
        };
        const onClose = () => {
          stream.off('drain', onDrain);
          stream.off('error', onError);
          reject(streamFatalError ?? new Error('Upload write stream closed before drain'));
        };
        stream.once('drain', onDrain);
        stream.once('error', onError);
        stream.once('close', onClose);
      });
    }
    if (streamFatalError) {
      throw streamFatalError;
    }
  };

  try {
    for await (const rawChunk of req) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      buffer = buffer.byteLength === 0 ? chunk : Buffer.concat([buffer, chunk]);

      let progress = true;
      while (progress && state !== 'done') {
        progress = false;

        if (state === 'preamble') {
          const idx = buffer.indexOf(firstBoundary);
          if (idx !== -1) {
            const after = idx + firstBoundary.byteLength;
            if (buffer.byteLength < after + 2) {
              break;
            }
            const suffix = buffer.subarray(after, after + 2).toString('latin1');
            if (suffix === '--') {
              state = 'done';
              buffer = Buffer.alloc(0);
              break;
            }
            if (suffix === '\r\n') {
              buffer = buffer.subarray(after + 2);
              state = 'headers';
              progress = true;
            } else {
              throw new StorageError('VALIDATION_CONTRACT_ERROR', 'Malformed multipart boundary preamble');
            }
          } else if (buffer.byteLength > firstBoundary.byteLength + 1024) {
            buffer = buffer.subarray(buffer.byteLength - firstBoundary.byteLength);
          }
        } else if (state === 'headers') {
          const headerEnd = buffer.indexOf('\r\n\r\n');
          if (headerEnd === -1) {
            if (buffer.byteLength > 8192) {
              throw new StorageError('VALIDATION_CONTRACT_ERROR', 'Multipart part headers too large');
            }
            break;
          }
          const headerText = buffer.subarray(0, headerEnd).toString('utf8');
          const parsed = parsePartHeaders(headerText);
          fieldCount += 1;
          if (fieldCount > maxFields) {
            throw new StorageError('VALIDATION_CONTRACT_ERROR', 'Too many multipart fields');
          }
          if (parsed.isFile && parsed.fieldName !== expectedFileField) {
            throw new StorageError(
              'VALIDATION_CONTRACT_ERROR',
              `Unexpected multipart file field "${parsed.fieldName}"`,
            );
          }
          if (parsed.isFile && archiveWritten) {
            throw new StorageError('VALIDATION_CONTRACT_ERROR', 'Duplicate archive file part');
          }
          currentPart = {
            fieldName: parsed.fieldName,
            isFile: parsed.isFile,
            textChunks: [],
            textBytes: 0,
          };
          buffer = buffer.subarray(headerEnd + 4);
          state = 'body';
          progress = true;
        } else if (state === 'body') {
          const boundaryIdx = buffer.indexOf(nextBoundary);
          if (boundaryIdx !== -1) {
            const afterBoundary = boundaryIdx + nextBoundary.byteLength;
            if (buffer.byteLength < afterBoundary + 2) {
              break;
            }
            const partSlice = buffer.subarray(0, boundaryIdx);
            if (currentPart!.isFile) {
              await writeFileChunk(partSlice);
              await closeFileStream();
            } else {
              currentPart!.textBytes += partSlice.byteLength;
              if (currentPart!.textBytes > maxFieldBytes) {
                throw new StorageError(
                  'VALIDATION_CONTRACT_ERROR',
                  `Multipart text field "${currentPart!.fieldName}" exceeds max size`,
                );
              }
              currentPart!.textChunks.push(partSlice);
              fields[currentPart!.fieldName] = Buffer.concat(currentPart!.textChunks).toString('utf8');
            }

            const trailer = buffer.subarray(afterBoundary, afterBoundary + 2).toString('latin1');
            if (trailer === '--') {
              state = 'done';
              buffer = Buffer.alloc(0);
              break;
            }
            if (trailer === '\r\n') {
              buffer = buffer.subarray(afterBoundary + 2);
              currentPart = null;
              state = 'headers';
              progress = true;
            } else {
              throw new StorageError('VALIDATION_CONTRACT_ERROR', 'Malformed multipart part boundary');
            }
          } else {
            // Keep tail equal to boundary length + 4 bytes in case boundary straddles chunks
            const safeKeep = nextBoundary.byteLength + 4;
            if (buffer.byteLength > safeKeep) {
              const flushLen = buffer.byteLength - safeKeep;
              const flushSlice = buffer.subarray(0, flushLen);
              if (currentPart!.isFile) {
                await writeFileChunk(flushSlice);
              } else {
                currentPart!.textBytes += flushSlice.byteLength;
                if (currentPart!.textBytes > maxFieldBytes) {
                  throw new StorageError(
                    'VALIDATION_CONTRACT_ERROR',
                    `Multipart text field "${currentPart!.fieldName}" exceeds max size`,
                  );
                }
                currentPart!.textChunks.push(flushSlice);
              }
              buffer = buffer.subarray(flushLen);
            }
          }
        }
      }
    }

    if (state !== 'done') {
      throw new StorageError('VALIDATION_CONTRACT_ERROR', 'Incomplete multipart/form-data stream');
    }

    await closeFileStream();
    return {
      fields,
      archiveFilePath: archiveWritten ? targetArchivePath : null,
      archiveByteLength,
      cleanup,
    };
  } catch (err) {
    try {
      await closeFileStream();
    } catch {
      // ignore close error on abort
    }
    cleanup();
    throw err;
  }
}
