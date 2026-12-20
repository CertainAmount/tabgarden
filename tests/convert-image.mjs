// Convert Image in Node: the parts that need no browser.
//  1. The Exif and ICC writers moved from src/heic-decode.js to src/image-meta.js (2026-12-20) write the same bytes as
//     before: tests/image-meta-before.mjs holds them as they were, and both get the same inputs (little- and big-endian
//     Exif, a profile of several JPEG segments, an Exif block too long for one segment, PNGs with and without colour
//     chunks). src/heic-decode.js imports them and keeps no copy of its own.
//  2. src/image-info.js on every made-up picture of research/convert-image/make_samples.py: kind, size, profile name,
//     GPS, frames, cut, CMYK, against expected.json; the profile names against Pillow's ImageCms (Python, nothing shared).
//  3. src/image-plan.js: the plan of every picture for JPG, PNG and WebP against expected.json; the turns of the eight
//     Exif orientations against Pillow's ImageOps.exif_transpose.
//  4. The page's sentences: every string key the page script names is in tools.mjs, every refusal and plan item has
//     words, the limits on the page are the code's (and limits.csv's).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ID = 'convert-image';
const RES = path.join(ROOT, 'research', ID);
const M = await import(path.join(ROOT, 'src/image-meta.js'));
const B = await import(path.join(ROOT, 'tests/image-meta-before.mjs'));
const I = await import(path.join(ROOT, 'src/image-info.js'));
const PL = await import(path.join(ROOT, 'src/image-plan.js'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];
const py = (code, input) => execFileSync('python3', ['-I', '-c', code], { input, encoding: 'utf8', maxBuffer: 1 << 26 });
const blobBytes = async (x) => Buffer.from(await x.arrayBuffer());

// ---------- 1. the writers moved out of src/heic-decode.js write the same bytes ----------
{
  // a TIFF block: IFD0 with Orientation 6 (SHORT), Make, an Exif IFD with PixelXDimension (LONG) and PixelYDimension
  // (SHORT), and a GPS IFD; `pad` bytes of a MakerNote-like UNDEFINED value make it long
  const tiff = (le, pad = 0) => {
    const parts = [], w16 = (v) => (le ? [v & 255, v >> 8] : [v >> 8, v & 255]), w32 = (v) => (le ? [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24] : [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
    const ifd0 = 8, exif = ifd0 + 2 + 3 * 12 + 4, gps = exif + 2 + 3 * 12 + 4, data = gps + 2 + 12 + 4;
    parts.push(...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...w16(42), ...w32(ifd0));
    parts.push(...w16(3), ...w16(0x0112), ...w16(3), ...w32(1), ...w16(6), 0, 0, ...w16(0x8769), ...w16(4), ...w32(1), ...w32(exif), ...w16(0x8825), ...w16(4), ...w32(1), ...w32(gps), ...w32(0));
    parts.push(...w16(3), ...w16(0xa002), ...w16(4), ...w32(1), ...w32(4032), ...w16(0xa003), ...w16(3), ...w32(1), ...w16(3024), 0, 0, ...w16(0x927c), ...w16(7), ...w32(pad), ...w32(data), ...w32(0));
    parts.push(...w16(1), ...w16(1), ...w16(2), ...w32(2), 0x4e, 0, 0, 0, ...w32(0));
    const out = new Uint8Array(data + pad); out.set(parts); for (let i = data; i < out.length; i++) out[i] = i & 255;
    return out;
  };
  const sameBytes = async (a, b, what) => { const x = a instanceof Blob ? await blobBytes(a) : Buffer.from(a), y = b instanceof Blob ? await blobBytes(b) : Buffer.from(b); ok(x.equals(y), `${what}: the moved writer gives other bytes (${x.length} against ${y.length})`); };
  const tl = tiff(true), tb = tiff(false), tLong = tiff(true, 70000);
  for (const [t, what] of [[tl, 'little-endian'], [tb, 'big-endian'], [tLong, 'long']]) for (const [W, H] of [[3024, 4032], [70000, 2], [1, 1]]) await sameBytes(M.fixExif(t, W, H), B.fixExif(t, W, H), `fixExif ${what} ${W}x${H}`);
  // an encoder's JPEG: SOI, JFIF APP0, an APP2, then the rest
  const jpg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...'JFIF'.split('').map((c) => c.charCodeAt(0)), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xe2, 0, 4, 1, 2, 0xff, 0xdb, 0, 3, 9, 0xff, 0xd9]);
  const iccBig = new Uint8Array(150000).map((_, i) => (i * 7) & 255), iccSmall = new Uint8Array(3000).map((_, i) => i & 255);
  for (const [t, icc, what] of [[tl, null, 'Exif'], [tb, iccSmall, 'Exif + small profile'], [null, iccBig, 'profile of 3 segments'], [tLong, iccSmall, 'Exif too long + profile'], [null, null, 'nothing']]) {
    const a = M.jpegWithMeta(jpg, t, icc), b = B.jpegWithMeta(jpg, t, icc);
    eq(a.exifKept, b.exifKept, `jpegWithMeta ${what}: exifKept`);
    await sameBytes(a.bytes, b.bytes, `jpegWithMeta ${what}`);
  }
  { let e1, e2; try { M.jpegWithMeta(Uint8Array.from([0x89, 0x50]), tl, null); } catch (e) { e1 = e; } try { B.jpegWithMeta(Uint8Array.from([0x89, 0x50]), tl, null); } catch (e) { e2 = e; } eq([e1 && e1.code, e2 && e2.code], ['encode', 'encode'], 'jpegWithMeta refuses a non-JPEG the same way'); }
  // an encoder's PNG with sRGB, gAMA, cHRM, an iCCP and an eXIf before IDAT, and a text chunk after
  const crcT = (() => { const t = new Uint32Array(256); for (let k = 0; k < 256; k++) { let c = k; for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[k] = c >>> 0; } return t; })();
  const chunk = (type, data) => { const t = Buffer.from(type, 'latin1'), d = Buffer.from(data), h = Buffer.alloc(8), e = Buffer.alloc(4); h.writeUInt32BE(d.length); t.copy(h, 4); let c = 0xffffffff; for (const x of [t, d]) for (const v of x) c = crcT[(c ^ v) & 255] ^ (c >>> 8); e.writeUInt32BE((c ^ 0xffffffff) >>> 0); return Buffer.concat([h, d, e]); };
  const png = new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]), chunk('sRGB', [0]), chunk('gAMA', [0, 0, 0xb1, 0x8f]), chunk('cHRM', new Uint8Array(32)), chunk('iCCP', [65, 0, 0, 1, 2]), chunk('eXIf', tb), chunk('IDAT', [1, 2, 3]), chunk('tEXt', [65, 0, 66]), chunk('IEND', [])]));
  for (const [t, icc, what] of [[tl, null, 'Exif'], [null, iccSmall, 'profile'], [tl, iccSmall, 'Exif + profile'], [null, null, 'nothing']]) await sameBytes(await M.pngWithMeta(png, t, icc), await B.pngWithMeta(png, t, icc), `pngWithMeta ${what}`);
  // exifOf on PNG and WebP: the same block
  const webp = (() => { const ex = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from(tl)]); const c = (id, d) => { const h = Buffer.alloc(8); h.write(id, 0, 'latin1'); h.writeUInt32LE(d.length, 4); return Buffer.concat([h, d, d.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]); }; const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), c('VP8X', Buffer.from([8, 0, 0, 0, 0, 0, 0, 0, 0, 0])), c('EXIF', ex)]); const h = Buffer.alloc(8); h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(body.length, 4); return new Uint8Array(Buffer.concat([h, body])); })();
  for (const [k, b, what] of [['png', png, 'PNG eXIf'], ['webp', webp, 'WebP EXIF with its Exif header']]) await sameBytes(M.exifOf(k, b), B.exifOf(k, b), `exifOf ${what}`);
  // src/heic-decode.js takes them from src/image-meta.js and has none of its own
  const hd = fs.readFileSync(path.join(ROOT, 'src/heic-decode.js'), 'utf8');
  ok(/^import \{[^}]*\bfixExif\b[^}]*\bjpegWithMeta\b[^}]*\bpngWithMeta\b[^}]*\} from '\.\/image-meta\.js';$/m.test(hd.replace(/jpegWithMeta as jpegMeta/, 'jpegWithMeta')), 'src/heic-decode.js imports fixExif, jpegWithMeta and pngWithMeta from src/image-meta.js');
  for (const own of [/^export (async )?function (fixExif|pngWithMeta)\b/m, /^const (CRC|crc32|chunk|isTiff) =/m]) ok(!own.test(hd), `src/heic-decode.js keeps a copy of its own: ${own}`);
  lines.push(`the Exif and ICC writers moved to src/image-meta.js give the bytes they gave in src/heic-decode.js (${n} checks: fixExif, jpegWithMeta, pngWithMeta, exifOf), and src/heic-decode.js keeps no copy`);
}

// ---------- 2, 3. the reader and the plan on every made-up picture ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ci-'));
const DEV = path.join(tmp, 'samples');
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const D = (f) => path.join(DEV, f);
{
  const n0 = n;
  const infos = {};
  for (const [f, e] of Object.entries(EXP)) {
    let info = null, err = null;
    try { info = await I.imageInfo(new Uint8Array(fs.readFileSync(D(f)))); } catch (x) { err = x; }
    if (e.refuse) { ok(err instanceof I.InfoError && err.code === e.refuse, `${f}: refused as ${e.refuse}: ${err ? err.code : JSON.stringify(info)}`); continue; }
    ok(!err, `${f}: read: ${err && err.stack}`);
    infos[f] = info;
    eq([info.kind, info.w, info.h], [e.kind, e.w, e.h], `${f}: kind and size`);
    eq(!!info.gps, !!e.gps, `${f}: GPS`);
    eq(!!info.cut, !!e.cut, `${f}: cut`);
    eq(!!info.cmyk, !!e.cmyk, `${f}: CMYK`);
    if (e.frames) eq(info.frames, e.frames, `${f}: frames`);
    eq(!!info.animated, !!e.frames, `${f}: animated`);
    if (e.icc) eq(info.icc && info.icc.name, e.icc, `${f}: profile name`);
    else ok(!info.icc, `${f}: no profile: ${JSON.stringify(info.icc)}`);
    for (const [k, t] of [['jpg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp']]) {
      if (!(k in e)) continue;
      const p = PL.planOf(info, { type: t, name: f });
      eq(p.refuse ? { refuse: p.refuse.code } : p.items.map((x) => x.code), e[k], `${f} to ${k}: the plan`);
      if (!p.refuse && e.outW) eq([p.W, p.H], [e.outW, e.outH], `${f} to ${k}: the upright size`);
    }
  }
  // the profile names, read by Pillow's ImageCms (LittleCMS) from the same files
  const named = Object.keys(EXP).filter((f) => EXP[f].icc);
  const ref = JSON.parse(py('import sys,json,io\nfrom PIL import Image, ImageCms\nout={}\nfor p in sys.stdin.read().split("\\n"):\n  im=Image.open(p); out[p]=ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(io.BytesIO(im.info["icc_profile"]))).strip()\nprint(json.dumps(out))', named.map(D).join('\n')));
  for (const f of named) eq(infos[f].icc.name, ref[D(f)], `${f}: the profile name against Pillow's`);
  // the Exif keep choices: Keep all and Leave out
  eq(PL.planOf(infos['s04-orient6.jpg'], { type: 'image/png', keep: 'all' }).items.map((x) => x.code), ['orient', 'exifAll', 'jpgPng'], 's04 Keep all');
  eq(PL.planOf(infos['s04-orient6.jpg'], { type: 'image/png', keep: 'none' }).items.map((x) => x.code), ['orient', 'exifRemoved', 'jpgPng'], 's04 Leave out');
  eq(PL.planOf(infos['s03-alpha.png'], { type: 'image/jpeg', bg: '#ff8800' }).items[0], { code: 'fill', bg: '#FF8800' }, 's03 the chosen colour');
  lines.push(`the reader and the plan on ${Object.keys(EXP).length} made-up pictures: ${n - n0} checks, the ${named.length} profile names the same as Pillow's ImageCms`);
}
{ // the eight orientations: the canvas transform of orientMatrix applied to a 3 x 2 picture of distinct values, against
  // Pillow's exif_transpose of the same picture with the same tag
  const w = 3, h = 2, src = [...Array(w * h).keys()];
  const want = JSON.parse(py('import json\nfrom PIL import Image, ImageOps\nout={}\nfor o in range(1,9):\n  im=Image.new("L",(3,2)); im.putdata(list(range(6))); ex=im.getexif(); ex[0x0112]=o; im.info["exif"]=ex.tobytes()\n  t=ImageOps.exif_transpose(im)\n  out[o]=[t.size[0],t.size[1],list(t.getdata())]\nprint(json.dumps(out))'));
  for (let o = 1; o <= 8; o++) {
    const { W, H, m: [a, b, c, d, e, f] } = PL.orientMatrix(o, w, h), got = new Array(W * H).fill(-1);
    // the source pixel (x, y) covers [x, x+1) x [y, y+1); its centre lands at (a x' + c y' + e, b x' + d y' + f)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const X = a * (x + 0.5) + c * (y + 0.5) + e, Y = b * (x + 0.5) + d * (y + 0.5) + f; got[Math.floor(Y) * W + Math.floor(X)] = src[y * w + x]; }
    eq([W, H, got], want[o], `orientation ${o}: the turn against Pillow's exif_transpose`);
  }
  lines.push('the eight Exif orientations turn the pixels as Pillow\'s ImageOps.exif_transpose does');
}

// ---------- 4. the page's words and limits ----------
{
  const tools = await import(path.join(ROOT, 'tools.mjs'));
  const S = tools.TOOLS.find((t) => t.id === ID).strings.en, UI = tools.UI.en;
  const page = fs.readFileSync(path.join(ROOT, 'src/tools/convert-image.js'), 'utf8');
  const keys = new Set([...page.matchAll(/\bT\.(\w+)/g)].map((m) => m[1]).concat([...page.matchAll(/'(ci[A-Z]\w*)'/g)].map((m) => m[1])));
  for (const k of keys) ok(k in S || k in UI, `the page names T.${k}, which tools.mjs does not have`);
  for (const k of Object.keys(S)) ok(keys.has(k) || new RegExp(`\\b${k}\\b`).test(page), `tools.mjs has ${k}, which the page does not use`);
  // every refusal code of the reader, the plan and the worker has words in WHY, and every plan item in ITEM
  const codes = (file, re) => [...fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(re)].map((m) => m[1]);
  const why = /const WHY = \{([^}]*)\}/.exec(page)[1], item = /const ITEM = \{([\s\S]*?)\n\};/.exec(page)[1].replace(/\/\/.*$/gm, ''); // (comments left out: a name in a comment is not an entry)
  const refusals = new Set([...codes('src/image-info.js', /new InfoError\('(\w+)'/g), ...codes('src/image-plan.js', /code: '(\w+)'/g).filter((c) => ['same', 'side', 'pixels', 'webpSide'].includes(c)), ...codes('src/image-convert-worker.js', /code: (?:webp \? )?'(\w+)'/g), 'time', 'crashed', 'engine', 'unreadable', 'memory', 'failed']);
  for (const c of refusals) ok(new RegExp(`\\b${c}: '`).test(why), `the refusal code ${c} has no words in the page's WHY`);
  const items = codes('src/image-plan.js', /items\.push\(\{ code: '(\w+)'/g);
  for (const c of items) ok(new RegExp(`\\b${c}: \\(`).test(item), `the plan item ${c} has no words in the page's ITEM`);
  // the limits: the code's numbers, limits.csv's, and the page's
  eq(PL.DRAW.side, Number(/export const CANVAS_SIDE = (\d+)/.exec(fs.readFileSync(path.join(ROOT, 'src/common.js'), 'utf8'))[1]), 'DRAW.side is src/common.js CANVAS_SIDE');
  // limits.csv (where,limit,value,unit,tried,page,basis): the value of each of the code's limits, by its limit column
  const rows = fs.readFileSync(path.join(RES, 'limits.csv'), 'utf8').trim().split('\n').slice(1).map((l) => [...l.matchAll(/("([^"]|"")*"|[^,]*)(,|$)/g)].map((m) => m[1].replace(/^"|"$/g, '').replace(/""/g, '"')));
  const lim = (name) => { const r = rows.find((x) => x[1] === name); ok(r, `limits.csv has no row "${name}"`); return Number(r[2]); };
  eq([lim('bytes of one file'), lim('bytes of a PNG colour profile unpacked'), lim('megapixels of one picture'), lim('pixels on a side'), lim('pixels on a side of a WebP'), lim('bytes of the converted pictures together')], [I.LIMITS.bytes, I.LIMITS.iccBytes, PL.DRAW.megapixels, PL.DRAW.side, PL.DRAW.webpSide, PL.OUT_LIMIT], 'limits.csv has the limits the code uses');
  // the limit of one Convert is where the ZIP writer stops, counted the same way (2026-12-20 review: 4,096 MiB of the
  // pictures' bytes alone, a little over that, so just under it the pictures were kept and no ZIP made): src/common.js
  // zipBlob, run from its text up to its check (a list past the check goes on to load the ZIP library, here a throw)
  {
    const common = fs.readFileSync(path.join(ROOT, 'src/common.js'), 'utf8'), at = common.indexOf('export async function zipBlob(files) {');
    ok(at >= 0, 'src/common.js zipBlob');
    const zipBlob = new Function('loadZip', `${common.slice(at + 7, common.indexOf('\n}\n', at) + 2)}\nreturn zipBlob;`)(async () => { throw new Error('past the check'); });
    const zips = async (files) => { try { return (await zipBlob(files)) === null ? 'no ZIP' : 'ZIP'; } catch (e) { return e.message === 'past the check' ? 'ZIP' : String(e); } };
    const pics = (total, names) => { const sizes = names.map((nm) => PL.zipShare(0, nm)); const left = total - sizes.reduce((a, b) => a + b, 0); return names.map((nm, i) => ({ name: nm, blob: { size: i === 0 ? left - Math.floor(left / 2) : i === 1 ? Math.floor(left / 2) : 0 } })); };
    const names = ['photo-1.jpg', 'a long name of a picture, converted.webp', 'x.png'];
    for (const [total, want] of [[PL.OUT_LIMIT, 'ZIP'], [PL.OUT_LIMIT + 1, 'no ZIP']]) {
      const files = pics(total, names), shares = files.reduce((t, f) => t + PL.zipShare(f.blob.size, f.name), 0);
      eq([shares, await zips(files)], [total, want], `pictures whose shares add up to ${total} (OUT_LIMIT${total > PL.OUT_LIMIT ? ' + 1' : ''}): ${want}`);
    }
  }
  // the largest WebP, as Resize Image and Compress Image ask it too (overWebp): 16,383 a side passes, one more is refused
  eq([PL.overWebp(16383, 16383), PL.overWebp(16384, 1), PL.overWebp(1, 16384), PL.overDraw(16384, 100, 'image/webp')], [null, { code: 'webpSide', w: 16384, h: 1, limit: 16383 }, { code: 'webpSide', w: 1, h: 16384, limit: 16383 }, { code: 'webpSide', w: 16384, h: 100, limit: 16383 }], 'overWebp at and past 16,383');
  // found by the review of 2026-12-20: a WebP chunk size of 2^31 or more (read signed, the walk went backwards and
  // never ended), a second iCCP chunk (unpacked again each time), a 16-bit BMP (5 or 6 bits a channel, not 16)
  {
    const M2 = await import(path.join(ROOT, 'src/image-meta.js'));
    const neg = Uint8Array.from([...Buffer.from('RIFF'), 12, 0, 0, 0, ...Buffer.from('WEBP'), ...Buffer.from('XXXX'), 0xf0, 0xff, 0xff, 0xff]);
    eq(M2.exifOf('webp', neg), null, 'a WebP chunk of 4,294,967,280 bytes: exifOf ends (no Exif)');
    const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const crc = (b) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
    const chunk = (t, d) => { const body = Buffer.concat([Buffer.from(t, 'latin1'), d]), o = Buffer.alloc(4); o.writeUInt32BE(d.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(body)); return Buffer.concat([o, body, c]); };
    const zlib = await import('node:zlib');
    const small = zlib.deflateSync(Buffer.alloc(200)), big = zlib.deflateSync(Buffer.alloc(I.LIMITS.iccBytes + 1));
    const png2 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', Buffer.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 2, 0, 0, 0])), chunk('iCCP', Buffer.concat([Buffer.from('a\0\0'), small])), chunk('iCCP', Buffer.concat([Buffer.from('b\0\0'), big])), chunk('IEND', Buffer.alloc(0))]);
    let e2 = null; try { await I.imageInfo(new Uint8Array(png2)); } catch (e) { e2 = e; }
    eq(e2 && e2.code, null, 'a second iCCP chunk (over the unpacked limit) is not unpacked');
    // an AVIF turned a quarter by irot: its size and its limit are those of the picture as shown (s33 with ispe made 20 x 40,000)
    const av = Buffer.from(fs.readFileSync(D('s33-irot.avif'))), at = av.indexOf('ispe');
    av.writeUInt32BE(20, at + 8); av.writeUInt32BE(40000, at + 12);
    const ai = await I.imageInfo(new Uint8Array(av)), ar = PL.planOf(ai, { type: 'image/webp' }).refuse;
    eq([ai.w, ai.h, ar && ar.code, ar && ar.w, ar && ar.h], [40000, 20, 'side', 40000, 20], 'irot: the size and the side limit are read turned');
    const bmp = Buffer.alloc(54); bmp.write('BM', 0, 'latin1'); bmp.writeUInt32LE(54, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(4, 18); bmp.writeInt32LE(4, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(16, 28);
    const bi = await I.imageInfo(new Uint8Array(bmp));
    ok(!PL.planOf(bi, { type: 'image/jpeg' }).items.some((x) => x.code === 'depth16'), 'a 16-bit BMP is not said to have 16 bits per channel');
  }
  // the size of one file, held before it is read: a stand-in of LIMITS.bytes + 1 bytes is refused as 'big', one of
  // LIMITS.bytes is not refused for its size (a stand-in: a PNG's first bytes, the rest zeros; reading it whole throws)
  const bigFile = (size, head, name) => ({ size, name, type: '', slice(a = 0, b = size) { if (b - a > 16 << 20) throw new Error(`${b - a} bytes read at once`); const out = new Uint8Array(Math.max(0, b - a)); out.set(head.subarray(Math.min(a, head.length), Math.min(b, head.length))); return new Blob([out]); }, arrayBuffer() { throw new Error('the whole file read'); } });
  const head = fs.readFileSync(D('s03-alpha.png')).subarray(0, 64);
  let over = null; try { await I.imageInfo(bigFile(I.LIMITS.bytes + 1, head, 'a.png')); } catch (e) { over = e; }
  ok(over instanceof I.InfoError && over.code === 'big', `one byte over LIMITS.bytes refused as big: ${over && over.code}`);
  let at = null; try { at = await I.imageInfo(bigFile(I.LIMITS.bytes, head, 'a.png')); } catch (e) { at = e; }
  ok(!(at instanceof I.InfoError && at.code === 'big'), `a file of LIMITS.bytes not refused for its size: ${at && (at.code || at.message)}`);
  // an SVG told by its first characters: after a byte order mark, spaces, an XML declaration, comments or a doctype;
  // text that only looks like one is not, and many empty comments take no longer than a few (the walk is linear)
  const txt = (t) => new TextEncoder().encode(t);
  for (const [t, want] of [['<svg xmlns="x">', 'svg'], ['\ufeff  <?xml version="1.0"?>\n<!-- a -->\n<!-- b --><!DOCTYPE svg PUBLIC "x">\n<SVG>', 'svg'], ['<svgx>', ''], ['<!-- no end <svg>', ''], ['<html><svg>', ''], ['<!---->' + '\t<!---->\t<!---->'.repeat(27) + ' ', '']]) eq(I.kindOf(txt(t)), want, `kind of the text ${JSON.stringify(t.slice(0, 40))}`);
  const md = fs.readFileSync(path.join(ROOT, 'content/en/convert-image.md'), 'utf8');
  for (const s of [`${PL.DRAW.megapixels.toLocaleString('en-US')} megapixels`, `${(PL.DRAW.webpSide).toLocaleString('en-US')} px`, `${(PL.DRAW.side).toLocaleString('en-US')} px`, `${I.LIMITS.bytes / 1048576} MiB`, `${I.LIMITS.iccBytes / 1048576} MiB`]) ok(md.includes(s), `the page says ${s}`);
  ok(!/\[\[[A-Z-]+\]\]/.test(md), 'the page has no place left to fill');
  // the page's table of sizes: each row's sizes are research/convert-image/results.csv's (the pictures the browser wrote),
  // written as the result lines write them (src/common.js humanSize), and its percentage theirs
  const res = fs.readFileSync(path.join(RES, 'results.csv'), 'utf8').trim().split('\n').map((l) => l.split(','));
  const col = (r, c) => r[res[0].indexOf(c)];
  // (src/common.js reads the page as it loads, so its humanSize is cut out of the file and run alone)
  const hs = /export function humanSize\(n\) \{[\s\S]*?\n\}/.exec(fs.readFileSync(path.join(ROOT, 'src/common.js'), 'utf8'))[0].replace('export ', '');
  const humanSize = new Function(`${hs}; return humanSize;`)();
  const table = [...md.matchAll(/^\| `([^`]+)` → `([^`]+)` \|[^|]*\| ([\d.]+ K?B) \| ([\d.]+ K?B) \| (\d+)% \|$/gm)];
  ok(table.length >= 6, `the page's table of sizes has ${table.length} rows`);
  for (const [, a, b, before, after, pct] of table) {
    const r = res.find((x) => col(x, 'src') === a && col(x, 'dst') === b && col(x, 'keep') === 'noloc');
    ok(r, `results.csv has ${a} → ${b}`);
    const i = Number(col(r, 'bytes_in')), o = Number(col(r, 'bytes_out'));
    eq([before, after, Number(pct)], [humanSize(i), humanSize(o), Math.round((o / i) * 100)], `the page's sizes of ${a} → ${b}`);
  }
  lines.push(`the page's ${keys.size} string keys are in tools.mjs, ${refusals.size} refusal codes and ${items.length} plan items have words, the limits are limits.csv's and the page's`);
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`convert-image: ${n} checks`);
