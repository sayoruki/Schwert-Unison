import zlib from 'node:zlib';
import { createPixelBuffer } from '../pixel-editor/pixelEngine.ts';
import type { PixelBuffer } from '../pixel-editor/types.ts';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.byteLength, 0);
  const crcInput = Buffer.concat([typeBuf, Buffer.from(data)]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, Buffer.from(data), crcBuf]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decodes standard 8-bit PNG images (RGBA, RGB, Gray+Alpha, Gray, Indexed+tRNS)
 * into exact 1:1 RGBA PixelBuffer bytes in Node.js without external dependencies.
 */
export function decodePngBytesNode(pngBytes: Uint8Array): PixelBuffer {
  const buf = Buffer.from(pngBytes);
  if (buf.byteLength < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let plte: Buffer | null = null;
  let trns: Buffer | null = null;
  const idatChunks: Buffer[] = [];

  let offset = 8;
  while (offset + 12 <= buf.byteLength) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.byteLength) {
      throw new Error(`Truncated PNG chunk "${type}"`);
    }
    const chunkData = buf.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      if (chunkData.byteLength < 13) throw new Error('Invalid PNG IHDR chunk');
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      interlace = chunkData[12];
    } else if (type === 'PLTE') {
      plte = Buffer.from(chunkData);
    } else if (type === 'tRNS') {
      trns = Buffer.from(chunkData);
    } else if (type === 'IDAT') {
      idatChunks.push(Buffer.from(chunkData));
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0) {
    throw new Error('PNG missing valid IHDR dimensions');
  }
  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bit depth ${bitDepth}; expected 8-bit PNG`);
  }
  if (interlace !== 0) {
    throw new Error('Interlaced Adam7 PNG decoding is not supported server-side');
  }

  const samplesPerPixel =
    colorType === 6
      ? 4
      : colorType === 2
        ? 3
        : colorType === 4
          ? 2
          : colorType === 0 || colorType === 3
            ? 1
            : 0;

  if (samplesPerPixel === 0) {
    throw new Error(`Unsupported PNG colorType ${colorType}`);
  }

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const bpp = samplesPerPixel;
  const stride = width * bpp;
  const expectedLen = (1 + stride) * height;
  if (inflated.byteLength < expectedLen) {
    throw new Error('PNG IDAT stream shorter than expected image dimensions');
  }

  const recon = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowIn = y * (1 + stride);
    const filter = inflated[rowIn];
    const rowOut = y * stride;

    for (let i = 0; i < stride; i += 1) {
      const rawByte = inflated[rowIn + 1 + i];
      const a = i >= bpp ? recon[rowOut + i - bpp] : 0;
      const b = y > 0 ? recon[rowOut - stride + i] : 0;
      const c = y > 0 && i >= bpp ? recon[rowOut - stride + i - bpp] : 0;

      let value: number;
      if (filter === 0) value = rawByte;
      else if (filter === 1) value = (rawByte + a) & 0xff;
      else if (filter === 2) value = (rawByte + b) & 0xff;
      else if (filter === 3) value = (rawByte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) value = (rawByte + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG scanline filter ${filter}`);

      recon[rowOut + i] = value;
    }
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dst = (y * width + x) * 4;
      const src = (y * width + x) * bpp;
      if (colorType === 6) {
        rgba[dst] = recon[src];
        rgba[dst + 1] = recon[src + 1];
        rgba[dst + 2] = recon[src + 2];
        rgba[dst + 3] = recon[src + 3];
      } else if (colorType === 2) {
        rgba[dst] = recon[src];
        rgba[dst + 1] = recon[src + 1];
        rgba[dst + 2] = recon[src + 2];
        rgba[dst + 3] = 255;
      } else if (colorType === 4) {
        const g = recon[src];
        rgba[dst] = g;
        rgba[dst + 1] = g;
        rgba[dst + 2] = g;
        rgba[dst + 3] = recon[src + 1];
      } else if (colorType === 0) {
        const g = recon[src];
        rgba[dst] = g;
        rgba[dst + 1] = g;
        rgba[dst + 2] = g;
        rgba[dst + 3] = 255;
      } else if (colorType === 3) {
        const idx = recon[src];
        if (!plte || idx * 3 + 2 >= plte.byteLength) {
          throw new Error(`Invalid indexed PNG palette index ${idx}`);
        }
        rgba[dst] = plte[idx * 3];
        rgba[dst + 1] = plte[idx * 3 + 1];
        rgba[dst + 2] = plte[idx * 3 + 2];
        rgba[dst + 3] = trns && idx < trns.byteLength ? trns[idx] : 255;
      }
    }
  }

  return createPixelBuffer(width, height, rgba);
}

/**
 * Encodes a PixelBuffer to exact 8-bit RGBA PNG bytes using zlib deflate.
 */
export function encodePixelBufferToPngNode(buffer: PixelBuffer): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(buffer.width, 0);
  ihdr.writeUInt32BE(buffer.height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowBytes = 1 + buffer.width * 4;
  const raw = Buffer.alloc(rowBytes * buffer.height);
  for (let y = 0; y < buffer.height; y += 1) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0; // filter None
    const srcStart = y * buffer.width * 4;
    raw.set(buffer.data.subarray(srcStart, srcStart + buffer.width * 4), rowStart + 1);
  }

  const compressed = zlib.deflateSync(raw);
  return new Uint8Array(
    Buffer.concat([
      PNG_SIGNATURE,
      makeChunk('IHDR', ihdr),
      makeChunk('IDAT', compressed),
      makeChunk('IEND', new Uint8Array(0)),
    ]),
  );
}
