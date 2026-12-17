import { createPixelBuffer } from './pixelEngine.ts';
import type { PixelBuffer } from './types.ts';

/**
 * Decodes a PNG Blob into a raw PixelBuffer using an offscreen canvas with
 * nearest-neighbor settings (no scaling or interpolation).
 */
export async function decodePngBlobToPixelBuffer(blob: Blob): Promise<PixelBuffer> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Unable to acquire 2D canvas context for PNG decoding');
    }
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, 0, 0);
    const imgData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return createPixelBuffer(bitmap.width, bitmap.height, imgData.data);
  } finally {
    bitmap.close();
  }
}

/**
 * Encodes a PixelBuffer to lossless PNG bytes at exact 1:1 native dimensions.
 */
export async function encodePixelBufferToPngBytes(buffer: PixelBuffer): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = buffer.width;
  canvas.height = buffer.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to acquire 2D canvas context for PNG encoding');
  }
  ctx.imageSmoothingEnabled = false;
  const imageData = new ImageData(new Uint8ClampedArray(buffer.data), buffer.width, buffer.height);
  ctx.putImageData(imageData, 0, 0);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((out) => {
      if (!out) {
        reject(new Error('Failed to encode pixel buffer as PNG'));
        return;
      }
      resolve(out);
    }, 'image/png');
  });

  const arrayBuffer = await blob.arrayBuffer();
  return new Uint8Array(arrayBuffer);
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}
