// A small PNG reader and writer for tests (node:zlib for inflate and CRC), independent of the Rust code in
// src/png/ so the modules' reader and writer are checked against something else. Used by png-wasm.mjs and
// png-e2e.cjs. decode() gives every pixel as RGBA with 16-bit samples (8-bit v -> v*257, lower depths scaled),
// palette and tRNS expanded, alpha-0 RGB kept.
const zlib = require('node:zlib');
const assert = require('node:assert/strict');
const CH = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
function chunks(buf) {
  assert.equal(buf.subarray(0, 8).toString('latin1'), '\x89PNG\r\n\x1a\n', 'signature');
  const out = [];
  for (let p = 8; p < buf.length;) {
    const n = buf.readUInt32BE(p), type = buf.subarray(p + 4, p + 8).toString('latin1'), body = buf.subarray(p + 8, p + 8 + n);
    assert.equal(zlib.crc32(buf.subarray(p + 4, p + 8 + n)) >>> 0, buf.readUInt32BE(p + 8 + n), type + ' CRC');
    out.push({ type, body }); p += 12 + n;
  }
  return out;
}
// every pixel as RGBA with 16-bit samples (8-bit v -> v*257, low depths scaled), palette and tRNS expanded
function decode(buf) {
  const cs = chunks(buf), ih = cs[0].body;
  const w = ih.readUInt32BE(0), h = ih.readUInt32BE(4), bd = ih[8], ct = ih[9], il = ih[12];
  const raw = zlib.inflateSync(Buffer.concat(cs.filter((c) => c.type === 'IDAT').map((c) => c.body)));
  const plte = cs.find((c) => c.type === 'PLTE')?.body, trns = cs.find((c) => c.type === 'tRNS')?.body;
  const nch = CH[ct], bits = nch * bd, bpp = Math.max(1, bits >> 3), maxv = (1 << bd) - 1;
  const out = new Uint16Array(w * h * 4);
  const passes = il ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  let pos = 0;
  for (const [x0, y0, dx, dy] of passes) {
    if (x0 >= w || y0 >= h) continue;
    const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy), rb = Math.ceil(pw * bits / 8);
    let prev = new Uint8Array(rb);
    for (let r = 0; r < ph; r++) {
      const ft = raw[pos], line = Uint8Array.from(raw.subarray(pos + 1, pos + 1 + rb)); pos += rb + 1;
      for (let i = 0; i < rb; i++) {
        const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        const pr = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][ft];
        line[i] = (line[i] + pr) & 255;
      }
      prev = line;
      const s = (k) => bd === 16 ? (line[k * 2] << 8) | line[k * 2 + 1] : bd === 8 ? line[k] : (line[(k * bd) >> 3] >> (8 - bd - ((k * bd) & 7))) & maxv;
      for (let c = 0; c < pw; c++) {
        const o = ((y0 + r * dy) * w + x0 + c * dx) * 4, sc = (v) => Math.round(v * 65535 / maxv);
        if (ct === 3) { const i = s(c); out[o] = plte[i * 3] * 257; out[o + 1] = plte[i * 3 + 1] * 257; out[o + 2] = plte[i * 3 + 2] * 257; out[o + 3] = (trns && i < trns.length ? trns[i] : 255) * 257; continue; }
        const v = [...Array(nch)].map((_, k) => s(c * nch + k));
        let px;
        if (ct === 0) px = [v[0], v[0], v[0], trns && trns.readUInt16BE(0) === v[0] ? 0 : maxv];
        else if (ct === 2) px = [v[0], v[1], v[2], trns && trns.readUInt16BE(0) === v[0] && trns.readUInt16BE(2) === v[1] && trns.readUInt16BE(4) === v[2] ? 0 : maxv];
        else if (ct === 4) px = [v[0], v[0], v[0], v[1]];
        else px = v;
        for (let k = 0; k < 4; k++) out[o + k] = sc(px[k]);
      }
    }
  }
  return { w, h, bd, ct, px: out, types: cs.map((c) => c.type), cs };
}

// A PNG from unfiltered rows, with extra chunks before IDAT (each [type, body]); stored deflate, so it is big.
function makePng(w, h, bd, ct, rows, extra = []) {
  const chunk = (t, b) => { const l = Buffer.alloc(4); l.writeUInt32BE(b.length); const tb = Buffer.concat([Buffer.from(t, 'latin1'), b]); const c = Buffer.alloc(4); c.writeUInt32BE(zlib.crc32(tb) >>> 0); return Buffer.concat([l, tb, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w); ih.writeUInt32BE(h, 4); ih[8] = bd; ih[9] = ct;
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', ih), ...extra.map(([t, b]) => chunk(t, b)), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows.map((r) => Buffer.concat([Buffer.from([0]), r]))), { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}
const samePixels = (a, b) => a.w === b.w && a.h === b.h && Buffer.compare(Buffer.from(a.px.buffer), Buffer.from(b.px.buffer)) === 0;
module.exports = { chunks, decode, makePng, samePixels };
