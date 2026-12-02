// Uniform access to the input: a Uint8Array, an ArrayBuffer, or a Blob (File) read a slice at a time.
// Anything with size, slice(start, end) and slice(...).arrayBuffer() is taken as a Blob.
import { Sha256 } from './sha256.js';

export const CHUNK = 4 * 1024 * 1024;

export function toSource(input) {
  if (input instanceof ArrayBuffer) input = new Uint8Array(input);
  if (input instanceof Uint8Array) {
    const b = input;
    return { kind: 'bytes', size: b.length, bytes: b, read: async (o, n) => b.subarray(o, Math.min(b.length, o + n)), part: (a, e) => b.subarray(a, e) };
  }
  if (input && typeof input.size === 'number' && typeof input.slice === 'function') {
    const blob = input;
    return {
      kind: 'blob', size: blob.size, blob,
      read: async (o, n) => new Uint8Array(await blob.slice(o, Math.min(blob.size, o + n)).arrayBuffer()),
      part: (a, e) => blob.slice(a, e),
    };
  }
  return null;
}

// SHA-256 of everything in a source except the given [start, end) spans, and how many bytes that is
export async function hashExcept(src, spans) {
  const h = new Sha256();
  const s = spans.slice().sort((a, b) => a[0] - b[0]);
  let at = 0, length = 0;
  const take = async (a, e) => { for (let o = a; o < e; o += CHUNK) h.update(await src.read(o, Math.min(CHUNK, e - o))); length += e - a; };
  for (const [a, e] of s) { if (a > at) await take(at, a); at = Math.max(at, e); }
  if (at < src.size) await take(at, src.size);
  return { hash: h.hex(), length };
}

// SHA-256 of [start, end) of a source, read in pieces of CHUNK bytes
export async function hashRange(src, start, end) {
  const h = new Sha256();
  for (let o = start; o < end; o += CHUNK) h.update(await src.read(o, Math.min(CHUNK, end - o)));
  return h.hex();
}
