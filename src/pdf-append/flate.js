// zlib (RFC 1950/1951) through the standard Compression Streams API, and the
// PNG row filters (RFC 2083 section 6) used by PDF predictors >= 10 and by PNG.
import { PdfError } from './parse.js';

export const canInflate = () => typeof DecompressionStream === 'function';
export const canDeflate = () => typeof CompressionStream === 'function';

function concat(chunks, total) {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}

// Returns { data, complete }. complete is false when the stream ended in an
// error (truncated input, bad checksum, trailing bytes); data then holds what
// was produced before the error. Throws PdfError when output passes maxOut.
export async function inflate(input, maxOut) {
  if (!canInflate()) throw new PdfError('inflate-unavailable', 'this runtime has no DecompressionStream');
  const ds = new DecompressionStream('deflate');
  const w = ds.writable.getWriter();
  w.write(input).catch(() => {});
  w.close().catch(() => {});
  const r = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  let complete = true;
  try {
    for (;;) {
      const { value, done } = await r.read();
      if (done) break;
      total += value.length;
      if (total > maxOut) {
        r.cancel().catch(() => {});
        throw new PdfError('stream-too-large', `decoded stream is larger than ${maxOut} bytes`);
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof PdfError) throw e;
    complete = false;
  }
  return { data: concat(chunks, total), complete };
}

// Returns compressed bytes, or null if the runtime cannot compress.
export async function deflate(input) {
  if (!canDeflate()) return null;
  const cs = new CompressionStream('deflate');
  const w = cs.writable.getWriter();
  w.write(input).catch(() => {});
  w.close().catch(() => {});
  const r = cs.readable.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { value, done } = await r.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  return concat(chunks, total);
}

// Undo PNG filters. data holds rows of (1 filter byte + rowBytes). Writes
// rowBytes per row into out starting at outPos. Returns bytes consumed.
export function unfilter(data, pos, rows, rowBytes, bpp, out, outPos) {
  let prev = -1; // index of previous row in out, -1 for none
  for (let y = 0; y < rows; y++) {
    if (pos + 1 + rowBytes > data.length) throw new PdfError('filter-truncated', 'filtered data is too short');
    const ft = data[pos++];
    const o = outPos + y * rowBytes;
    switch (ft) {
      case 0:
        out.set(data.subarray(pos, pos + rowBytes), o);
        break;
      case 1:
        for (let i = 0; i < rowBytes; i++) out[o + i] = (data[pos + i] + (i >= bpp ? out[o + i - bpp] : 0)) & 255;
        break;
      case 2:
        for (let i = 0; i < rowBytes; i++) out[o + i] = (data[pos + i] + (prev >= 0 ? out[prev + i] : 0)) & 255;
        break;
      case 3:
        for (let i = 0; i < rowBytes; i++) {
          const a = i >= bpp ? out[o + i - bpp] : 0;
          const b = prev >= 0 ? out[prev + i] : 0;
          out[o + i] = (data[pos + i] + ((a + b) >> 1)) & 255;
        }
        break;
      case 4:
        for (let i = 0; i < rowBytes; i++) {
          const a = i >= bpp ? out[o + i - bpp] : 0;
          const b = prev >= 0 ? out[prev + i] : 0;
          const c = i >= bpp && prev >= 0 ? out[prev + i - bpp] : 0;
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          out[o + i] = (data[pos + i] + pr) & 255;
        }
        break;
      default:
        throw new PdfError('filter-bad-type', `unknown PNG filter type ${ft}`);
    }
    pos += rowBytes;
    prev = o;
  }
  return pos;
}
