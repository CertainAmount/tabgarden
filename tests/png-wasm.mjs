// Unit test of the PNG WebAssembly modules (src/png/png-same.wasm, png-fewer.wasm) in Node, without a browser.
// Pixels are compared with a decoder written here on node:zlib (not the Rust decoder inside the modules), so a
// fault shared by the module's reader and writer is not hidden. Inputs: the development set of the PNG test plan
// (bets/webtools/improve/data/round14-png/dev, its small tracked files; PNG_DEV_SET overrides the folder).
// Run: node tests/png-wasm.mjs   (exit code 0 = all passed)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PNG_DIR = path.join(ROOT, 'src/png');
const DEV = process.env.PNG_DEV_SET || path.join(ROOT, '../improve/data/round14-png/dev/inputs');
const results = [];
const ok = (m) => results.push(m);

import { createRequire } from 'node:module';
const { chunks, decode, makePng } = createRequire(import.meta.url)('./png-read.cjs');

// ---------- the module, called the way the page's worker calls it ----------
const mods = {};
// the module's one import: progress in thousandths (recorded, to check it rises and ends near the end)
let progressSeen = [];
const IMPORTS = { env: { tg_progress: (t) => progressSeen.push(t) } };
for (const k of ['same', 'fewer']) {
  const bytes = fs.readFileSync(path.join(PNG_DIR, `png-${k}.wasm`));
  mods[k] = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(mods[k]), [{ module: 'env', name: 'tg_progress', kind: 'function' }], `${k}: the module imports only its progress callback`);
  const gz = zlib.gzipSync(bytes, { level: 9 }).length;
  const limit = k === 'same' ? 100 * 1024 : 160 * 1024;
  assert.ok(gz <= limit, `${k}: gzip -9 ${gz} bytes > ${limit}`);
  ok(`png-${k}.wasm: ${bytes.length} bytes, gzip level 9 ${gz} bytes (limit ${limit}), one import (progress)`);
}
{ // the committed modules are the ones SHA256SUMS names
  const sums = Object.fromEntries(fs.readFileSync(path.join(PNG_DIR, 'SHA256SUMS'), 'utf8').trim().split('\n').map((l) => l.split(/\s+/).reverse()));
  for (const k of ['same', 'fewer']) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(PNG_DIR, `png-${k}.wasm`))).digest('hex'), sums[`png-${k}.wasm`], `png-${k}.wasm matches SHA256SUMS`);
  ok('SHA256SUMS matches both modules');
}
function run(kind, input, mode = kind === 'same' ? 0 : 1) {
  const ex = new WebAssembly.Instance(mods[kind], IMPORTS).exports;
  const p = ex.tg_alloc(input.length);
  new Uint8Array(ex.memory.buffer, p, input.length).set(input);
  const status = ex.tg_run(p, input.length, mode);
  const n = ex.tg_out_len();
  return { status, info: [0, 1, 2, 3, 4].map((i) => ex.tg_info(i)), out: n ? Buffer.from(new Uint8Array(ex.memory.buffer, ex.tg_out_ptr(), n)) : null };
}
const KEEP = ['gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'pHYs'];
const ALLOWED = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', ...KEEP]);
const samePixels = (a, b) => a.w === b.w && a.h === b.h && Buffer.compare(Buffer.from(a.px.buffer), Buffer.from(b.px.buffer)) === 0;

if (!fs.existsSync(DEV)) { console.error(`development set not found: ${DEV} (set PNG_DEV_SET)`); process.exit(1); }
const have = (n) => fs.existsSync(path.join(DEV, n));
const read = (n) => fs.readFileSync(path.join(DEV, n));

// ---------- same pixels ----------
const SAME = ['chart-2.png', 'meta-1.png', 'meta-3.png', 'pal-1.png', 'pal-2.png', 'inter-2.png', 'gray-2.png', 'logo-4.png', 'tiny-1.png', 'tiny-2.png', 'opt-1.png', 'grad-1.png'];
for (const n of SAME.filter(have)) {
  const input = read(n), a = decode(input), r = run('same', input);
  assert.ok([0, 1].includes(r.status), `${n}: status ${r.status}`);
  if (r.status === 1) { assert.equal(r.out, null, `${n}: kept files return no bytes`); ok(`same ${n}: not smaller, original kept`); continue; }
  assert.ok(r.out.length < input.length, `${n}: smaller`);
  const b = decode(r.out);
  assert.ok(samePixels(a, b), `${n}: every pixel (alpha-0 RGB and 16-bit values included) is the same`);
  for (const t of KEEP) {
    const x = a.cs.filter((c) => c.type === t).map((c) => c.body.toString('hex')), y = b.cs.filter((c) => c.type === t).map((c) => c.body.toString('hex'));
    assert.deepEqual(y, x, `${n}: ${t} kept byte for byte`);
  }
  assert.ok(b.types.every((t) => ALLOWED.has(t)), `${n}: no other chunk left: ${b.types}`);
  assert.equal(r.info[3], a.types.some((t) => !ALLOWED.has(t)) ? 1 : 0, `${n}: metadata flag`);
  assert.ok(run('same', input).out.equals(r.out), `${n}: same bytes on a second run`);
  ok(`same ${n}: ${input.length} -> ${r.out.length} bytes, pixels and colour chunks the same, ${a.types.filter((t) => !ALLOWED.has(t)).join('+') || 'nothing'} removed, repeatable`);
}
{ // 16-bit pixels stay 16-bit, and a file with alpha-0 pixels of different RGB keeps those RGB values
  const mk = makePng;
  const w = 64, h = 32;
  const deep = mk(w, h, 16, 2, [...Array(h)].map((_, y) => { const b = Buffer.alloc(w * 6); for (let x = 0; x < w * 3; x++) b.writeUInt16BE((x * 1031 + y * 7) & 0xffff, x * 2); return b; }));
  const r = run('same', deep); const d = decode(r.out);
  assert.equal(d.bd, 16, '16-bit stays 16-bit'); assert.ok(samePixels(decode(deep), d), '16-bit pixels the same');
  const clear = mk(w, h, 8, 6, [...Array(h)].map((_, y) => { const b = Buffer.alloc(w * 4); for (let x = 0; x < w; x++) { b[x * 4] = x * 4; b[x * 4 + 1] = y * 8; b[x * 4 + 2] = 77; b[x * 4 + 3] = x % 2 ? 0 : 255; } return b; }), [['tEXt', Buffer.from('Comment\0secret note')], ['tIME', Buffer.from([7, 234, 11, 29, 12, 0, 0])]]);
  const rc = run('same', clear); const dc = decode(rc.out);
  assert.ok(samePixels(decode(clear), dc), 'alpha-0 pixels keep their RGB'); assert.ok(!dc.types.includes('tEXt') && !dc.types.includes('tIME'), 'tEXt and tIME removed');
  ok('same: synthetic 16-bit RGB kept 16-bit with the same values; alpha-0 RGB kept; tEXt and tIME removed');
  // more than 40 MP is refused before any pixel is read: a header of 8001 x 5000 with no real data
  const big = mk(8001, 5000, 8, 0, [Buffer.alloc(1)]);
  for (const k of ['same', 'fewer']) { const t = run(k, big); assert.equal(t.status, -2, `${k}: over 40 MP refused`); assert.deepEqual(t.info.slice(0, 2), [8001, 5000]); }
  // exactly 40 MP passes the size check (it then fails on its missing data, as a damaged file)
  assert.equal(run('same', mk(8000, 5000, 8, 0, [Buffer.alloc(1)])).status, -1, '40 MP is not refused for its size');
  ok('both: 8001 x 5000 refused for size (status -2 with width and height), 8000 x 5000 is not');
}
for (const [k, n] of [['same', 'photo-2.png'], ['fewer', 'photo-2.png']].filter(([, n]) => have(n))) {
  progressSeen = []; run(k, read(n));
  assert.ok(progressSeen.length > 20, `${k} ${n}: progress sent ${progressSeen.length} times`);
  assert.ok(progressSeen.every((t, i) => t >= 0 && t <= 1000 && (i === 0 || t !== progressSeen[i - 1])), `${k} ${n}: progress values 0..1000, only when changed`);
  // never back (2026-11-30: fewer colours went 250 -> 150 -> 250 between colour reduction and encoding)
  const back = progressSeen.findIndex((t, i) => i > 0 && t < progressSeen[i - 1]);
  assert.equal(back, -1, `${k} ${n}: progress went back ${progressSeen.slice(Math.max(0, back - 2), back + 2).join(' -> ')}`);
  assert.ok(progressSeen.at(-1) >= 900, `${k} ${n}: progress ends at ${progressSeen.at(-1)}`);
  ok(`${k} ${n}: progress reported ${progressSeen.length} times, last ${progressSeen.at(-1)}/1000`);
}
// ---------- the reader takes the image data a piece at a time (src/png/rust/png.rs Inflate) ----------
{
  const chunk = (t, b) => { const l = Buffer.alloc(4); l.writeUInt32BE(b.length); const tb = Buffer.concat([Buffer.from(t, 'latin1'), b]); const c = Buffer.alloc(4); c.writeUInt32BE(zlib.crc32(tb) >>> 0); return Buffer.concat([l, tb, c]); };
  // the same file with its compressed data cut into IDAT chunks of other sizes (1 byte, empty, odd sizes)
  const rechunk = (buf, sizes, extra = []) => {
    const cs = chunks(buf), z = Buffer.concat(cs.filter((c) => c.type === 'IDAT').map((c) => c.body)), parts = [];
    for (let p = 0, i = 0; p < z.length; i++) { const n = sizes[i % sizes.length]; parts.push(z.subarray(p, p + n)); p += n; }
    const before = cs.filter((c) => c.type !== 'IDAT' && c.type !== 'IEND');
    return Buffer.concat([buf.subarray(0, 8), ...before.map((c) => chunk(c.type, c.body)), ...extra.map(([t, b]) => chunk(t, b)), ...parts.map((p) => chunk('IDAT', p)), chunk('IEND', Buffer.alloc(0))]);
  };
  const withData = (buf, z, extra = []) => { // the file's chunks with other compressed data
    const cs = chunks(buf).filter((c) => c.type !== 'IDAT' && c.type !== 'IEND');
    return Buffer.concat([buf.subarray(0, 8), ...cs.map((c) => chunk(c.type, c.body)), ...extra.map(([t, b]) => chunk(t, b)), chunk('IDAT', z), chunk('IEND', Buffer.alloc(0))]);
  };
  const acTL = ['acTL', Buffer.from([0, 0, 0, 1, 0, 0, 0, 0])];
  for (const n of ['chart-2.png', 'inter-2.png', 'pal-1.png'].filter(have)) {
    const input = read(n), want = run('same', input);
    for (const sizes of [[1], [0, 7, 1, 4096], [65537, 3]]) {
      const r = run('same', rechunk(input, sizes));
      assert.equal(r.status, want.status, `${n} in IDAT pieces ${sizes}: status`);
      assert.ok((r.out === null && want.out === null) || r.out.equals(want.out), `${n} in IDAT pieces ${sizes}: same result bytes`);
    }
  }
  ok('reader: the same file split into IDAT chunks of 1 byte, empty and odd sizes gives the same result bytes');
  // a 16-bit and an 8-bit image (rows of increasing values), as unfiltered rows
  const w = 40, h = 30;
  const rows16 = [...Array(h)].map((_, y) => { const b = Buffer.alloc(w * 6); for (let i = 0; i < w * 3; i++) b.writeUInt16BE((i * 977 + y * 131) & 0xffff, i * 2); return b; });
  const raw16 = Buffer.concat(rows16.map((r) => Buffer.concat([Buffer.from([0]), r])));
  const deep = makePng(w, h, 16, 2, rows16);
  const half = zlib.deflateSync(raw16).subarray(0, 200); // cut short inside the deflate data
  const badFilter = Buffer.from(raw16); badFilter[(w * 6 + 1) * 5] = 9; // row 5 says filter type 9
  const longer = Buffer.concat([zlib.deflateSync(Buffer.concat([raw16, Buffer.alloc(5000, 7)]))]); // more data than the image needs
  const cases = [
    ['cut-off compressed data', withData(deep, half), -1, 6],
    ['filter type 9', withData(deep, zlib.deflateSync(badFilter)), -1, 7],
    ['too little image data', withData(deep, zlib.deflateSync(raw16.subarray(0, raw16.length - 10))), -1, 7],
  ];
  for (const [what, file, st, why] of cases) {
    for (const [k, f, label] of [['same', file, ''], ['fewer', file, ' (16-bit, given back by fewer colours)'], ['same', rechunk(file, [1 << 20], [acTL]), ' (animated)']]) {
      const r = run(k, f); assert.equal(r.status, st, `${what}${label} ${k}: status ${r.status}`); assert.equal(r.info[4], why, `${what}${label} ${k}: reason ${r.info[4]}`);
    }
  }
  assert.equal(run('same', withData(deep, longer)).status, 0, 'data beyond the image is not read');
  assert.equal(run('fewer', withData(deep, longer)).status, 3, 'fewer: 16-bit with data beyond the image given back');
  // palette index past the palette's end: damaged (reason 7), also when given back as animated
  const pal = makePng(4, 2, 8, 3, [Buffer.from([0, 1, 0, 1]), Buffer.from([1, 0, 2, 0])], [['PLTE', Buffer.from([0, 0, 0, 255, 255, 255])]]);
  for (const f of [pal, rechunk(pal, [1 << 20], [acTL])]) for (const k of ['same', 'fewer']) { const r = run(k, f); assert.equal(r.status, -1); assert.equal(r.info[4], 7, `${k}: palette index 2 of 2 entries`); }
  ok('reader: cut-off data (zlib), filter type 9 and short data (image data) refused with the same reasons in both formats, also for files given back unchanged; data past the image is ignored; palette index past the end refused');
}
for (const k of ['same', 'fewer']) {
  const ex = new WebAssembly.Instance(mods[k], IMPORTS).exports;
  assert.equal(typeof ex.tg_oom, 'function', `${k}: tg_oom exported`); assert.equal(ex.tg_oom(), 0, `${k}: no failed allocation yet`);
  assert.equal(ex.tg_tune, undefined, `${k}: no measurement hook in the module`);
}
ok('both: tg_oom (memory could not grow) exported and 0; no measurement exports');
{ // memory: a 16-bit 40-megapixel file given back by fewer colours keeps no pixels (the file's copy is freed too)
  const w = 8000, h = 5000, row = Buffer.alloc(1 + w * 6);
  const z = zlib.deflateSync(Buffer.concat(Array(h).fill(row)), { level: 1 });
  const f = makePng(1, 1, 16, 2, [Buffer.alloc(6)]);
  const file = Buffer.concat([f.subarray(0, 8), (() => { const ih = Buffer.from(chunks(f)[0].body); ih.writeUInt32BE(w); ih.writeUInt32BE(h, 4); const tb = Buffer.concat([Buffer.from('IHDR'), ih]); const l = Buffer.alloc(4); l.writeUInt32BE(13); const c = Buffer.alloc(4); c.writeUInt32BE(zlib.crc32(tb) >>> 0); return Buffer.concat([l, tb, c]); })(),
    (() => { const tb = Buffer.concat([Buffer.from('IDAT'), z]); const l = Buffer.alloc(4); l.writeUInt32BE(z.length); const c = Buffer.alloc(4); c.writeUInt32BE(zlib.crc32(tb) >>> 0); return Buffer.concat([l, tb, c]); })(),
    Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])]);
  const ex = new WebAssembly.Instance(mods.fewer, IMPORTS).exports;
  const p = ex.tg_alloc(file.length); new Uint8Array(ex.memory.buffer, p, file.length).set(file);
  assert.equal(ex.tg_run(p, file.length, 1), 3, '16-bit 40 MP given back');
  const mb = ex.memory.buffer.byteLength / 2 ** 20;
  assert.ok(mb < file.length / 2 ** 20 + 16, `memory ${mb.toFixed(0)} MB for a ${(file.length / 2 ** 20).toFixed(1)} MB file (the pixels would be 320 MB)`);
  ok(`fewer: 8000 x 5000 16-bit file given back with ${mb.toFixed(0)} MB of module memory (its pixels would take 320 MB)`);
}
// ---------- damaged and other files: refused with a reason, no output ----------
const BROKEN = { 'broken-1.png': 2, 'broken-2.png': 3, 'broken-3.png': 1, 'broken-4.png': 1 };
for (const [n, why] of Object.entries(BROKEN).filter(([n]) => have(n))) for (const k of ['same', 'fewer']) {
  const r = run(k, read(n));
  assert.equal(r.status, -1, `${k} ${n}: refused`); assert.equal(r.info[4], why, `${k} ${n}: reason`); assert.equal(r.out, null);
}
ok('both: the 4 damaged development files are refused (cut off, CRC, text file, empty) with their reason and no output');
for (const n of ['apng-1.png', 'apng-2.png'].filter(have)) for (const k of ['same', 'fewer']) {
  const r = run(k, read(n)); assert.equal(r.status, 2, `${k} ${n}: animated PNG given back`); assert.equal(r.out, null);
}
ok('both: animated PNGs are given back unchanged (status 2)');

// ---------- fewer colours ----------
const FEWER = ['chart-2.png', 'logo-4.png', 'gray-2.png', 'grad-1.png', 'meta-1.png', 'inter-1.png', 'logo-1.png'];
for (const n of FEWER.filter(have)) {
  const input = read(n), a = decode(input), r = run('fewer', input);
  assert.equal(r.status, 0, `${n}: fewer colours status ${r.status}`);
  const b = decode(r.out);
  assert.equal(b.ct, 3, `${n}: indexed colour`); const npal = b.cs.find((c) => c.type === 'PLTE').body.length / 3;
  assert.ok(npal <= 256, `${n}: palette ${npal}`);
  assert.ok(b.types.every((t) => ALLOWED.has(t)), `${n}: no other chunk left`);
  for (let i = 0; i < a.px.length; i += 4) if (a.px[i + 3] === 0) assert.equal(b.px[i + 3], 0, `${n}: fully transparent stays fully transparent`);
  assert.ok(run('fewer', input).out.equals(r.out), `${n}: same bytes on a second run`);
  ok(`fewer ${n}: ${input.length} -> ${r.out.length} bytes (${(100 * (1 - r.out.length / input.length)).toFixed(1)}% smaller), ${npal} colours, repeatable`);
}
for (const n of ['pal-1.png', 'tiny-2.png', 'meta-3.png'].filter(have)) {
  const input = read(n), r = run('fewer', input);
  assert.ok([4, 5].includes(r.status), `${n}: 256 colours or fewer go to same pixels (status ${r.status})`);
  assert.ok(r.info[2] <= 256, `${n}: colour count ${r.info[2]}`);
  if (r.out) assert.ok(samePixels(decode(input), decode(r.out)), `${n}: same pixels`);
}
ok('fewer: files with 256 colours or fewer take the same-pixels path (status 4/5) and keep every pixel');
{ // soft alpha made here (no files): a linear alpha ramp, a radial fade and a feathered cut-out (a shape whose edge
  // is blurred, as background removers give), each over a noisy colour field (well over 256 colours). The test
  // plan's alpha line (2026-11-29-png-prereg.md Q4): mean alpha error of the partly transparent pixels <= 2.0
  // (0..255), largest <= 32, fully transparent stays 0; opaque pixels stay opaque (>= 253).
  const w = 240, h = 180;
  let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  const field = [...Array(w * h)].map((_, i) => { const x = i % w, y = (i / w) | 0;
    return [128 + 100 * Math.sin(x / 19) * Math.cos(y / 27), 128 + 100 * Math.sin((x + y) / 31), 128 + 100 * Math.cos(x / 15 - y / 21)].map((v) => Math.max(0, Math.min(255, Math.round(v + (rnd() - 0.5) * 20)))); });
  const blur = (m, r, times) => { // box blur r, repeated: close to a Gaussian edge
    let a = Float64Array.from(m);
    for (let t = 0; t < times; t++) for (const [dx, dy] of [[1, 0], [0, 1]]) {
      const b = new Float64Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let k = -r; k <= r; k++) { const X = x + dx * k, Y = y + dy * k; if (X >= 0 && X < w && Y >= 0 && Y < h) { s += a[Y * w + X]; n++; } } b[y * w + x] = s / n; }
      a = b;
    }
    return a;
  };
  const shape = [...Array(w * h)].map((_, i) => { const x = i % w, y = (i / w) | 0; return ((x - 120) / 85) ** 2 + ((y - 90) / 60) ** 2 <= 1 || Math.hypot(x - 190, y - 45) < 30 ? 1 : 0; });
  const cases = {
    'alpha ramp': (i) => (i % w) / (w - 1),
    'radial fade': (i) => Math.max(0, 1 - Math.hypot(i % w - w / 2, ((i / w) | 0) - h / 2) / (h / 2)) ** 1.5,
    'feathered cut-out (wide)': ((a) => (i) => a[i])(blur(shape, 3, 3)),
    'feathered cut-out (narrow)': ((a) => (i) => a[i])(blur(shape, 1, 3)),
  };
  const said = [];
  for (const [name, alpha] of Object.entries(cases)) {
    const rows = [...Array(h)].map((_, y) => { const b = Buffer.alloc(w * 4); for (let x = 0; x < w; x++) { const i = y * w + x, a = Math.round(255 * Math.min(1, Math.max(0, alpha(i)))); b.set(a ? [...field[i], a] : [0, 0, 0, 0], x * 4); } return b; });
    const input = makePng(w, h, 8, 6, rows), a = decode(input), r = run('fewer', input);
    assert.equal(r.status, 0, `${name}: status ${r.status}`);
    const b = decode(r.out);
    let semi = 0, sum = 0, max = 0, zeroMoved = 0, opaqueLow = 0, opaque = 0;
    for (let i = 3; i < a.px.length; i += 4) {
      const x = a.px[i] / 257, y = b.px[i] / 257; // decode() gives 16-bit samples (8-bit v -> v*257)
      if (x === 0) { if (y !== 0) zeroMoved++; } else if (x === 255) { opaque++; if (y < 253) opaqueLow++; } else { semi++; sum += Math.abs(x - y); max = Math.max(max, Math.abs(x - y)); }
    }
    const mean = sum / semi;
    assert.ok(mean <= 2.0 && max <= 32, `${name}: mean alpha error ${mean.toFixed(2)} (<= 2.0), largest ${max} (<= 32) over ${semi} partly transparent pixels`);
    assert.equal(zeroMoved, 0, `${name}: fully transparent pixels stay fully transparent`);
    // (the radial fade has a single opaque pixel, which the palette may merge with its neighbours: the test plan's
    // M7 does not use this count there either)
    if (opaque >= 100) assert.equal(opaqueLow, 0, `${name}: opaque pixels stay opaque (>= 253): ${opaqueLow} of ${opaque} lower`);
    said.push(`${name} ${mean.toFixed(2)}/${max}`);
  }
  ok(`fewer: soft alpha (made here) mean/largest alpha error of partly transparent pixels: ${said.join(', ')}; transparent and opaque pixels kept`);
}
{ const deep = ['deep-1.png', 'deep-2.png'].filter(have); for (const n of deep) assert.equal(run('fewer', read(n)).status, 3, `${n}: 16-bit given back`); if (deep.length) ok(`fewer: 16-bit files given back (${deep.join(', ')})`); }

{ // the crate notices published as /vendor/LICENSE-png-crates.txt match Cargo.lock (needs cargo; skipped without)
  const { spawnSync } = await import('node:child_process');
  if (spawnSync('cargo', ['--version']).status === 0) {
    const r = spawnSync(process.execPath, [path.join(PNG_DIR, 'licenses.mjs'), '--check'], { encoding: 'utf8' });
    assert.equal(r.status, 0, 'THIRD-PARTY.txt: ' + r.stderr + r.stdout);
    ok('THIRD-PARTY.txt lists every crate in the modules with its license text (licenses.mjs --check)');
  } else ok('THIRD-PARTY.txt check skipped: no cargo');
}
console.log(results.join('\n'));
console.log(`PNG WASM OK (${results.length} checks groups)`);
