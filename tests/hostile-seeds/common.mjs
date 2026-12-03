// Shared by the hostile seeds of every tool (tests/hostile-seeds/<tool id>.mjs, TOOL_TESTS hostile.seed): bytes, little and
// big-endian numbers, text a markup file can hold, a ZIP of stored entries, and the JPEG that three tools' seeds start
// from. A change here runs the e2e sections of every tool whose seed file imports it (tests/scope.mjs).
export const te = new TextEncoder();
export const cat = (...parts) => { const bs = parts.map((p) => (typeof p === 'string' ? te.encode(p) : p instanceof Uint8Array ? p : Uint8Array.from(p))); const o = new Uint8Array(bs.reduce((a, b) => a + b.length, 0)); let k = 0; for (const b of bs) { o.set(b, k); k += b.length; } return o; };
export const be32 = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
export const le16 = (n) => [n & 255, (n >>> 8) & 255];
export const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24];
// the body as text a markup file can hold: bytes read as Latin-1, markup characters escaped, controls (not allowed in
// XML) as spaces
export const xmlText = (b) => { let s = ''; for (const c of b) s += c === 38 ? '&amp;' : c === 60 ? '&lt;' : c === 62 ? '&gt;' : c === 34 ? '&quot;' : (c < 32 && c !== 9 && c !== 10) ? ' ' : String.fromCharCode(c); return s; };
export const utf8Of = (b) => te.encode(xmlText(b));

// ---------- ZIP, entries stored ----------
const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
export const crc32 = (b) => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
export function zip(entries) {
  const local = [], central = []; let off = 0;
  for (const { name, data } of entries) {
    const n = typeof name === 'string' ? te.encode(name) : name, d = typeof data === 'string' ? te.encode(data) : data, crc = crc32(d);
    const head = cat([0x50, 0x4b, 3, 4], le16(20), le16(0x800), le16(0), le16(0), le16(0x21), le32(crc), le32(d.length), le32(d.length), le16(n.length), le16(0), n);
    central.push(cat([0x50, 0x4b, 1, 2], le16(20), le16(20), le16(0x800), le16(0), le16(0), le16(0x21), le32(crc), le32(d.length), le32(d.length), le16(n.length), le16(0), le16(0), le16(0), le16(0), le32(0), le32(off), n));
    local.push(head, d); off += head.length + d.length;
  }
  const cd = cat(...central);
  return cat(...local, cd, [0x50, 0x4b, 5, 6], le16(0), le16(0), le16(entries.length), le16(entries.length), le32(cd.length), le32(off), le16(0));
}

// JPEG: the body in an XMP packet (as text) and in comment segments, then a minimal frame
export function jpeg(body) {
  const seg = (m, payload) => cat([0xff, m], [(payload.length + 2) >> 8, (payload.length + 2) & 255], payload);
  const parts = [[0xff, 0xd8]];
  const xmp = cat('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="10,0N"><exif:UserComment>', utf8Of(body.subarray(0, 20000)), '</exif:UserComment></rdf:Description></rdf:RDF></x:xmpmeta>');
  parts.push(seg(0xe1, xmp));
  for (let i = 0; i < body.length; i += 60000) parts.push(seg(0xfe, body.subarray(i, i + 60000)));
  parts.push(seg(0xdb, cat([0], new Uint8Array(64).fill(1))), seg(0xc0, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]), seg(0xc4, cat([0], [0, 1], new Uint8Array(14), [0])), seg(0xda, [1, 1, 0, 0, 0x3f, 0]), [0, 0, 0xff, 0xd9]);
  return cat(...parts);
}
