// HEIC, HEIF and AVIF/WebP/PNG decoding for HEIC to JPG (src/tools/heic-to-jpg.js), kept apart from that page so other
// image tools can take HEIC with it later.
//
// No HEVC decoder is shipped. Pictures are decoded by the browser:
// 1. createImageBitmap first: Safari 17+ opens HEIC itself; AVIF, WebP and PNG open in current browsers (caniuse).
// 2. If that fails and the file is HEIC, the HEIF container is read here (ISO base media boxes: pitm, iinf, iloc,
//    iref, iprp/ipco/ipma, idat) and each coded tile is handed to WebCodecs VideoDecoder, which uses the decoder of
//    the device and system when there is one (W3C WebCodecs HEVC registration: the description is the hvcC box).
//    The tiles are drawn on one canvas, cut to the grid's output size and turned/mirrored as irot/imir/clap say.
// 3. If neither works, the file is refused with a sentence that says so and what to try instead.
// Metadata: the Exif block of the picture (HEIF Exif item, WebP EXIF chunk, PNG eXIf chunk) is copied into the
// result with its orientation set to 1 (the pixels are already upright) and, by default, the location taken out by
// Remove Location's engine (src/location-meta.js). The ICC colour profile of a HEIC decoded through WebCodecs is copied
// too; pictures the browser decodes itself come out in sRGB and get none (see convert).
import { makeCanvas, freeCanvas, canvasToBlob, canvasFits, CanvasLimitError } from './common.js';
import { stripLocation, LocError } from './location-meta.js';

// ---------- engine ----------
export class HeicError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const fourcc = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const uN = (b, o, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[o + i]; return v; };
const need = (b, end) => { if (end > b.length) throw new HeicError('cut'); };

// boxes of b between off and end: { type, start, body, end }
function* boxes(b, off, end) {
  while (off < end) {
    if (off + 8 > end) throw new HeicError('broken', { why: 'box header' });
    let size = u32(b, off), hdr = 8;
    const type = fourcc(b, off + 4);
    if (size === 1) { need(b, off + 16); size = uN(b, off + 8, 8); hdr = 16; } else if (size === 0) size = end - off;
    if (size < hdr) throw new HeicError('broken', { why: 'box size' });
    if (off + size > end) throw new HeicError(end === b.length ? 'cut' : 'broken', { why: `${type} box` });
    yield { type, start: off, body: off + hdr, end: off + size };
    off += size;
  }
}
const child = (b, box, type, skip = 0) => { for (const x of boxes(b, box.body + skip, box.end)) if (x.type === type) return x; return null; };

// What the first bytes say: 'jpeg', 'png', 'webp', 'gif', 'heic', 'avif', 'heif' (HEIF of another codec), or ''.
// HEIC and AVIF share the ISO base media file format; brands in the ftyp box tell them apart.
export function kindOf(head) {
  const b = head;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 8 && u32(b, 0) === 0x89504e47 && u32(b, 4) === 0x0d0a1a0a) return 'png';
  if (b.length >= 12 && fourcc(b, 0) === 'RIFF' && fourcc(b, 8) === 'WEBP') return 'webp';
  if (b.length >= 6 && /^GIF8[79]a$/.test(String.fromCharCode(...b.subarray(0, 6)))) return 'gif';
  if (b.length >= 16 && fourcc(b, 4) === 'ftyp') {
    const size = Math.min(u32(b, 0), b.length), brands = [fourcc(b, 8)];
    for (let o = 16; o + 4 <= size; o += 4) brands.push(fourcc(b, o));
    if (brands.some((x) => x === 'avif' || x === 'avis')) return 'avif';
    if (brands.some((x) => /^he(ic|ix|im|is|vc|vx|vm|vs)$/.test(x))) return 'heic';
    if (brands.some((x) => x === 'mif1' || x === 'msf1' || x === 'mif2')) return 'heif';
  }
  return '';
}

// The image items of a HEIF file, read from its meta box.
export function readHeif(b) {
  let meta = null;
  for (const x of boxes(b, 0, b.length)) if (x.type === 'meta') { meta = x; break; }
  if (!meta) throw new HeicError('nostill'); // an image sequence only (a burst or a Live Photo saved as a track), or not HEIF
  const m = { ...meta, body: meta.body + 4 }; // FullBox
  const items = new Map(), item = (id) => { if (!items.has(id)) items.set(id, { id, type: '', hidden: false, props: [], refs: {}, from: {} }); return items.get(id); };
  let primary = 0, idat = null, ipco = [], groups = [];
  for (const x of boxes(b, m.body, m.end)) {
    const v = b[x.body];
    if (x.type === 'pitm') primary = v === 0 ? u16(b, x.body + 4) : u32(b, x.body + 4);
    else if (x.type === 'idat') idat = [x.body, x.end];
    else if (x.type === 'grpl') groups = [...boxes(b, x.body, x.end)].map((g) => g.type); // entity groups: 'ster' = a stereo pair
    else if (x.type === 'iinf') {
      const o = x.body + 4 + (v === 0 ? 2 : 4);
      for (const e of boxes(b, o, x.end)) {
        if (e.type !== 'infe') continue;
        const ev = b[e.body], flags = uN(b, e.body + 1, 3);
        if (ev < 2) continue; // versions 0 and 1 have no item type (they describe files, not pictures)
        const idLen = ev === 2 ? 2 : 4, id = uN(b, e.body + 4, idLen), it = item(id);
        it.type = fourcc(b, e.body + 4 + idLen + 2); it.hidden = !!(flags & 1);
        if (it.type === 'mime') { // content_type after the name
          let p = e.body + 4 + idLen + 6; while (p < e.end && b[p]) p++; p++;
          let q = p; while (q < e.end && b[q]) q++;
          it.mime = String.fromCharCode(...b.subarray(p, Math.min(q, p + 100)));
        }
      }
    } else if (x.type === 'iloc') {
      const a = b[x.body + 4], c = b[x.body + 5], os = a >> 4, ls = a & 15, bs = c >> 4, is = v === 1 || v === 2 ? c & 15 : 0;
      let p = x.body + 6;
      const rd = (n) => { need(b, p + n); const r = uN(b, p, n); p += n; return r; };
      const count = rd(v < 2 ? 2 : 4);
      for (let i = 0; i < count; i++) {
        const it = item(rd(v < 2 ? 2 : 4));
        it.method = v === 1 || v === 2 ? rd(2) & 15 : 0;
        rd(2); // data reference index: 0 = this file
        const base = rd(bs), n = rd(2);
        it.extents = [];
        for (let k = 0; k < n; k++) { if (is) rd(is); const off = rd(os), len = rd(ls); it.extents.push([base + off, len]); }
      }
      if (p > x.end) throw new HeicError('broken', { why: 'iloc' });
    } else if (x.type === 'iref') {
      const w = v === 0 ? 2 : 4;
      for (const r of boxes(b, x.body + 4, x.end)) {
        const from = uN(b, r.body, w), n = u16(b, r.body + w), to = [];
        need(b, r.body + w + 2 + n * w);
        for (let k = 0; k < n; k++) to.push(uN(b, r.body + w + 2 + k * w, w));
        (item(from).refs[r.type] ||= []).push(...to);
        for (const t of to) (item(t).from[r.type] ||= []).push(from);
      }
    } else if (x.type === 'iprp') {
      for (const y of boxes(b, x.body, x.end)) {
        if (y.type === 'ipco') ipco = [...boxes(b, y.body, y.end)];
        else if (y.type === 'ipma') {
          const yv = b[y.body], yf = b[y.body + 3];
          let p = y.body + 4; const n = u32(b, p); p += 4;
          for (let i = 0; i < n; i++) {
            need(b, p + 5);
            const id = yv < 1 ? u16(b, p) : u32(b, p); p += yv < 1 ? 2 : 4;
            const k = b[p++], it = item(id);
            for (let j = 0; j < k; j++) {
              need(b, p + 2);
              let e, idx;
              if (yf & 1) { const s = u16(b, p); p += 2; e = !!(s & 0x8000); idx = s & 0x7fff; } else { const s = b[p++]; e = !!(s & 0x80); idx = s & 0x7f; }
              if (idx) it.props.push({ idx, essential: e });
            }
          }
          if (p > y.end) throw new HeicError('broken', { why: 'ipma' });
        }
      }
    }
  }
  for (const it of items.values()) it.props = it.props.map((p) => ({ ...p, box: ipco[p.idx - 1] })).filter((p) => p.box);
  return { items, primary, idat, b, groups };
}

// the bytes of an item (file extents, or extents of the idat box)
function itemData(h, it) {
  if (!it.extents || !it.extents.length) throw new HeicError('broken', { why: `item ${it.id} has no data` });
  if (it.method === 1 && !h.idat) throw new HeicError('broken', { why: 'idat' });
  if (it.method !== 0 && it.method !== 1) throw new HeicError('unsupported', { why: 'item data built from other items' });
  const [o0, end0] = it.method === 1 ? h.idat : [0, h.b.length];
  const parts = it.extents.map(([off, len]) => { const s = o0 + off, e = len ? s + len : end0; if (e > end0 || s > end0) throw new HeicError('cut'); return h.b.subarray(s, e); });
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out;
}
const prop = (h, it, type) => it.props.find((p) => p.box.type === type);
const props = (h, it, type) => it.props.filter((p) => p.box.type === type);
const pbody = (h, p) => h.b.subarray(p.box.body, p.box.end);

// codec string for an hvcC record (ISO/IEC 14496-15 Annex E): hvc1.<space><idc>.<compat, bits reversed>.<tier><level>.<constraints>
export function hevcCodec(c) {
  if (c.length < 23 || c[0] !== 1) throw new HeicError('broken', { why: 'hvcC' });
  const space = c[1] >> 6, tier = (c[1] >> 5) & 1, idc = c[1] & 31;
  let compat = u32(c, 2), rev = 0; for (let i = 0; i < 32; i++) { rev = (rev * 2) + (compat & 1); compat >>>= 1; }
  const cons = [...c.subarray(6, 12)]; while (cons.length && !cons[cons.length - 1]) cons.pop();
  return `hvc1.${space ? 'ABC'[space - 1] : ''}${idc}.${rev.toString(16).toUpperCase()}.${tier ? 'H' : 'L'}${c[12]}${cons.map((x) => '.' + x.toString(16).toUpperCase()).join('')}`;
}
// bit depth and chroma format from hvcC: 8-bit 4:2:0 is what the platform decoders take; others are tried anyway
export const hevcInfo = (c) => ({ chroma: c[16] & 3, depth: (c[17] & 7) + 8, profile: c[1] & 31 });

// nclx colour (ISO/IEC 23091-2 code points) -> VideoColorSpaceInit, only the values WebCodecs names
const PRIM = { 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020', 12: 'smpte432' };
const TRC = { 1: 'bt709', 6: 'smpte170m', 8: 'linear', 13: 'iec61966-2-1', 16: 'pq', 18: 'hlg' };
const MAT = { 0: 'rgb', 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020-ncl' };
function colorOf(h, it) {
  const out = { icc: null, nclx: null };
  for (const p of props(h, it, 'colr')) {
    const d = pbody(h, p), t = fourcc(d, 0);
    if ((t === 'prof' || t === 'rICC') && !out.icc) out.icc = d.subarray(4);
    else if (t === 'nclx' && d.length >= 11 && !out.nclx) out.nclx = { primaries: u16(d, 4), transfer: u16(d, 6), matrix: u16(d, 8), full: !!(d[10] & 0x80) };
  }
  return out;
}
function colorSpaceInit(n) {
  if (!n) return undefined;
  const c = {};
  if (PRIM[n.primaries]) c.primaries = PRIM[n.primaries];
  if (TRC[n.transfer]) c.transfer = TRC[n.transfer];
  if (MAT[n.matrix]) c.matrix = MAT[n.matrix];
  c.fullRange = n.full;
  return c;
}

// The plan for the primary picture: tiles (each one coded picture), the grid size, and the transforms in the order
// the file lists them. Throws HeicError for what this page does not convert.
export function planOf(h) {
  const p = h.items.get(h.primary);
  if (!h.primary || !p) throw new HeicError('broken', { why: 'no primary item' });
  const tiles = [];
  let w, h2, cols = 1, rows = 1;
  if (p.type === 'grid') {
    const g = itemData(h, p);
    if (g.length < 8 || g[0] !== 0) throw new HeicError('broken', { why: 'grid' });
    const big = g[1] & 1; rows = g[2] + 1; cols = g[3] + 1;
    w = big ? u32(g, 4) : u16(g, 4); h2 = big ? u32(g, 8) : u16(g, 6);
    const ids = p.refs.dimg || [];
    if (ids.length !== rows * cols) throw new HeicError('broken', { why: `grid of ${rows} x ${cols} with ${ids.length} tiles` });
    for (const id of ids) tiles.push(h.items.get(id));
  } else if (p.type === 'hvc1') {
    tiles.push(p);
  } else if (p.type === 'av01') throw new HeicError('codec', { codec: 'AV1' });
  else if (p.type === 'iovl' || p.type === 'iden' || p.type === 'tmap') throw new HeicError('unsupported', { why: `a primary picture made of other pictures (${p.type})` });
  else throw new HeicError('codec', { codec: p.type || '?' });
  for (const t of tiles) {
    if (!t || t.type !== 'hvc1') throw new HeicError('unsupported', { why: `a grid tile of type ${t ? t.type : 'none'}` });
    if (!prop(h, t, 'hvcC')) throw new HeicError('broken', { why: 'a tile without hvcC' });
    for (const q of t.props) if (q.essential && !['hvcC', 'ispe', 'colr', 'pixi', 'irot', 'imir', 'clap', 'lsel'].includes(q.box.type)) throw new HeicError('unsupported', { why: `an essential ${q.box.type} property` });
  }
  const ispe = (it) => { const q = prop(h, it, 'ispe'); if (!q) return null; const d = pbody(h, q); return [u32(d, 4), u32(d, 8)]; };
  const tileSize = ispe(tiles[0]);
  if (p.type !== 'grid') { const s = ispe(p); if (!s) throw new HeicError('broken', { why: 'no ispe' }); [w, h2] = s; }
  if (!tileSize) throw new HeicError('broken', { why: 'no tile size' });
  if (tileSize[0] * cols < w || tileSize[1] * rows < h2) throw new HeicError('broken', { why: 'tiles smaller than the grid' });
  // transforms (on the primary item; a derived grid carries them, its tiles should not)
  const ops = [];
  for (const q of p.props) {
    const d = pbody(h, q);
    if (q.box.type === 'irot') ops.push({ op: 'rot', k: d[0] & 3 }); // anti-clockwise, k x 90 degrees
    else if (q.box.type === 'imir') ops.push({ op: 'mir', axis: d[0] & 1 }); // 0: top and bottom swap, 1: left and right swap (as macOS ImageIO and Chrome's AVIF decoder do; research/heic-to-jpg)
    else if (q.box.type === 'clap') { const r = (o) => { const n = u32(d, o) | 0, dn = u32(d, o + 4); return dn ? n / dn : 0; }; ops.push({ op: 'clap', w: r(0), h: r(8), x: r(16), y: r(24) }); }
    else if (q.essential && !['hvcC', 'ispe', 'colr', 'pixi', 'lsel'].includes(q.box.type)) throw new HeicError('unsupported', { why: `an essential ${q.box.type} property` });
  }
  const hv = pbody(h, prop(h, tiles[0], 'hvcC'));
  // one decoder set-up serves every tile, so the tiles must share it (cameras write one hvcC for all)
  for (const t of tiles) { const c = pbody(h, prop(h, t, 'hvcC')); if (c.length !== hv.length || c.some((x, i) => x !== hv[i])) throw new HeicError('unsupported', { why: 'grid tiles coded with different settings' }); }
  const pixi = prop(h, p, 'pixi') || prop(h, tiles[0], 'pixi');
  const alphaIds = (p.from.auxl || []).filter((id) => { const a = h.items.get(id); if (!a) return false; const c = prop(h, a, 'auxC'); if (!c) return false; const urn = String.fromCharCode(...pbody(h, c).subarray(4, 64)).split('\0')[0]; return /auxid:1$|auxiliary:alpha$/.test(urn); });
  const extra = { depth: (p.from.auxl || []).some((id) => !alphaIds.includes(id)), thumbs: (p.from.thmb || []).length, burst: [...h.items.values()].filter((it) => !it.hidden && it.id !== h.primary && (it.type === 'hvc1' || it.type === 'grid') && !(it.refs.thmb || it.refs.auxl || it.refs.dimg)).length, gain: [...h.items.values()].some((it) => it.type === 'tmap'), stereo: (h.groups || []).includes('ster') };
  return { w, h: h2, cols, rows, tileW: tileSize[0], tileH: tileSize[1], tiles, ops, hvcC: hv, info: hevcInfo(hv), depth: pixi ? pbody(h, pixi)[5] : hevcInfo(hv).depth, colour: colorOf(h, p.type === 'grid' && !prop(h, p, 'colr') ? tiles[0] : p), alpha: alphaIds[0] ? h.items.get(alphaIds[0]) : null, extra };
}

// Final size and the canvas transform: source (grid) coordinates -> output coordinates, and the source rectangle
// that stays (clap). Each op works on the current picture.
export function geometry(plan) {
  let W = plan.w, H = plan.h, M = [1, 0, 0, 1, 0, 0]; // x' = a x + c y + e, y' = b x + d y + f
  let clip = [0, 0, plan.w, plan.h]; // in source coordinates
  const mul = (n, m) => [n[0] * m[0] + n[2] * m[1], n[1] * m[0] + n[3] * m[1], n[0] * m[2] + n[2] * m[3], n[1] * m[2] + n[3] * m[3], n[0] * m[4] + n[2] * m[5] + n[4], n[1] * m[4] + n[3] * m[5] + n[5]];
  const inv = (m) => { const det = m[0] * m[3] - m[1] * m[2]; return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det]; };
  for (const o of plan.ops) {
    if (o.op === 'rot') for (let i = 0; i < o.k; i++) { M = mul([0, -1, 1, 0, 0, W], M); [W, H] = [H, W]; } // 90 degrees anti-clockwise: (x, y) -> (y, W - x)
    else if (o.op === 'mir') M = mul(o.axis === 0 ? [1, 0, 0, -1, 0, H] : [-1, 0, 0, 1, W, 0], M);
    else if (o.op === 'clap') {
      const cw = Math.round(o.w), ch = Math.round(o.h);
      if (!(cw >= 1 && ch >= 1 && cw <= W && ch <= H)) throw new HeicError('broken', { why: 'clap' });
      const x0 = Math.round(o.x + (W - 1) / 2 - (cw - 1) / 2), y0 = Math.round(o.y + (H - 1) / 2 - (ch - 1) / 2);
      if (x0 < 0 || y0 < 0 || x0 + cw > W || y0 + ch > H) throw new HeicError('broken', { why: 'clap' });
      const I = inv(M), pts = [[x0, y0], [x0 + cw, y0 + ch]].map(([x, y]) => [I[0] * x + I[2] * y + I[4], I[1] * x + I[3] * y + I[5]]);
      const r = [Math.min(pts[0][0], pts[1][0]), Math.min(pts[0][1], pts[1][1]), Math.max(pts[0][0], pts[1][0]), Math.max(pts[0][1], pts[1][1])];
      clip = [Math.max(clip[0], r[0]), Math.max(clip[1], r[1]), Math.min(clip[2], r[2]), Math.min(clip[3], r[3])];
      M = mul([1, 0, 0, 1, -x0, -y0], M); W = cw; H = ch;
    }
  }
  return { W, H, M: M.map((v) => Math.round(v * 1e9) / 1e9), clip };
}

// WebCodecs: can this browser decode these tiles? (no decoding yet)
export async function hevcSupported(plan) {
  if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined') return { ok: false, why: 'no WebCodecs' };
  const config = { codec: hevcCodec(plan.hvcC), description: plan.hvcC.slice(), colorSpace: colorSpaceInit(plan.colour.nclx), optimizeForLatency: true };
  try { const s = await VideoDecoder.isConfigSupported(config); return s.supported ? { ok: true, config } : { ok: false, why: `VideoDecoder: ${config.codec} not supported` }; } catch (e) { return { ok: false, why: `VideoDecoder: ${e.message}` }; }
}

// Decodes every tile of `tiles` (same hvcC) and hands each frame to draw(frame, index); frames are closed after.
// A decoder that stops answering (a platform decoder can) ends with an error after `ms`.
// draw may return a promise (a frame whose colours are put right first); frames are drawn one after another.
async function decodeTiles(h, tiles, config, draw, ms = 30000) {
  let failed = null, got = 0, timer, chain = Promise.resolve();
  const dec = new VideoDecoder({
    output: (frame) => { chain = chain.then(async () => { try { if (!failed) await draw(frame, Math.round(frame.timestamp)); got++; } catch (e) { failed ||= e; } finally { frame.close(); } }); },
    error: (e) => { failed ||= e; },
  });
  try {
    dec.configure(config);
    for (let i = 0; i < tiles.length; i++) {
      if (failed) break;
      dec.decode(new EncodedVideoChunk({ type: 'key', timestamp: i, data: itemData(h, tiles[i]) }));
      // keep the queue short so a 48-megapixel picture does not hold every coded tile and frame at once
      // (a browser without the dequeue event is polled every 20 ms instead)
      while (dec.decodeQueueSize > 4 && !failed) await new Promise((r) => { dec.addEventListener('dequeue', r, { once: true }); setTimeout(r, 20); });
    }
    await Promise.race([dec.flush().then(() => chain), new Promise((_, rej) => { timer = setTimeout(() => rej(new HeicError('timeout')), ms); })]);
  } catch (e) { failed ||= e; } finally { clearTimeout(timer); if (dec.state !== 'closed') try { dec.close(); } catch {} }
  if (failed) throw failed instanceof HeicError ? failed : new HeicError('decode', { why: String(failed && failed.message || failed) });
  if (got !== tiles.length) throw new HeicError('decode', { why: `${got} of ${tiles.length} tiles decoded` });
}

// Tiles that are 10-bit, or store colour at more than 4:2:0, and that the decoder keeps on the graphics side (VideoFrame
// format null) cannot be read back or checked. In our test (two Sony 10-bit 4:2:2 files, Chrome 143, macOS) they came
// out about 17 to 19 levels brighter on average than macOS ImageIO and ffmpeg 8.1 decoded them, even though the
// frame's colour space matched the file. Such pictures are refused rather than saved with wrong colours.
// (The file's nclx box is not used to overrule the frame: on our sips files nclx says full range while the coded tiles
// say limited, and ImageIO and ffmpeg both followed the tiles, as the frames do.)
function colourCheck(frame, plan) {
  if (!frame.format && (plan.depth > 8 || plan.info.chroma !== 1)) throw new HeicError('colour');
}

// HEIC -> canvas through WebCodecs. Returns { canvas, W, H, alphaLost }.
export async function decodeHeic(h, plan, config) {
  const { W, H, M, clip } = geometry(plan);
  if (!canvasFits(W, H)) throw new CanvasLimitError(W, H);
  const [c, g] = makeCanvas(W, H);
  g.setTransform(M[0], M[1], M[2], M[3], M[4], M[5]);
  g.beginPath(); g.rect(clip[0], clip[1], clip[2] - clip[0], clip[3] - clip[1]); g.clip();
  const at = (i) => [(i % plan.cols) * plan.tileW, Math.floor(i / plan.cols) * plan.tileH];
  try {
    await decodeTiles(h, plan.tiles, config, (frame, i) => { colourCheck(frame, plan); const [x, y] = at(i); g.drawImage(frame, x, y, plan.tileW, plan.tileH); });
  } catch (e) { freeCanvas(c); throw e; }
  return { canvas: c, W, H, alphaLost: !!plan.alpha };
}

// ---------- metadata ----------
// The Exif TIFF block of a picture, or null: HEIF Exif item (4-byte offset to the TIFF header first), WebP EXIF chunk,
// PNG eXIf chunk. Blocks that do not start with a TIFF header are left out.
const isTiff = (t) => t.length >= 8 && ((t[0] === 0x49 && t[1] === 0x49 && t[2] === 42 && t[3] === 0) || (t[0] === 0x4d && t[1] === 0x4d && t[2] === 0 && t[3] === 42));
export function exifOf(kind, b, h) {
  let t = null;
  if (kind === 'heic' || kind === 'avif' || kind === 'heif') {
    const hh = h || readHeif(b);
    const ex = [...hh.items.values()].find((it) => it.type === 'Exif' && (it.refs.cdsc || []).includes(hh.primary)) || [...hh.items.values()].find((it) => it.type === 'Exif');
    if (ex) { const d = itemData(hh, ex); if (d.length > 4) { const off = u32(d, 0); t = d.subarray(4 + off); if (!isTiff(t) && fourcc(d, 4) === 'Exif') t = d.subarray(10); } }
  } else if (kind === 'webp') {
    for (let o = 12; o + 8 <= b.length;) { const id = fourcc(b, o), n = b[o + 4] | (b[o + 5] << 8) | (b[o + 6] << 16) | (b[o + 7] << 24); if (id === 'EXIF') { t = b.subarray(o + 8, o + 8 + n); if (fourcc(t, 0) === 'Exif') t = t.subarray(6); break; } o += 8 + n + (n & 1); }
  } else if (kind === 'png') {
    for (let o = 8; o + 12 <= b.length;) { const n = u32(b, o), id = fourcc(b, o + 4); if (id === 'eXIf') { t = b.subarray(o + 8, o + 8 + n); break; } if (id === 'IDAT' || id === 'IEND') break; o += 12 + n; }
  }
  return t && isTiff(t) ? t.slice() : null;
}
// ICC profile of a HEIF picture (colr box of type prof or rICC on the primary item, or on its first tile)
export function iccOf(kind, b, h) {
  if (kind !== 'heic' && kind !== 'avif' && kind !== 'heif') return null;
  try { const hh = h || readHeif(b); const p = hh.items.get(hh.primary); return p ? (colorOf(hh, p.type === 'grid' && !prop(hh, p, 'colr') ? hh.items.get((p.refs.dimg || [])[0]) || p : p).icc || null) : null; } catch { return null; }
}

// In a copy of a TIFF block: Orientation (IFD0, 0x0112) -> 1, PixelXDimension/PixelYDimension (Exif IFD) -> the new
// size. Values are changed in place, so no offset moves.
export function fixExif(t, W, H) {
  const b = t.slice(), le = b[0] === 0x49;
  const r16 = (o) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const r32 = (o) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : u32(b, o));
  const w16 = (o, v) => { if (le) { b[o] = v & 255; b[o + 1] = v >> 8; } else { b[o] = v >> 8; b[o + 1] = v & 255; } };
  const w32 = (o, v) => { for (let i = 0; i < 4; i++) b[o + (le ? i : 3 - i)] = (v >>> (8 * i)) & 255; };
  const entries = (ifd) => { if (!ifd || ifd + 2 > b.length) return []; const n = r16(ifd), out = []; for (let i = 0; i < n && ifd + 2 + 12 * i + 12 <= b.length; i++) out.push(ifd + 2 + 12 * i); return out; };
  const set = (e, v) => { const type = r16(e + 2), cnt = r32(e + 4); if (cnt !== 1) return; if (type === 3 && v <= 65535) w16(e + 8, v); else if (type === 4) w32(e + 8, v); };
  let exifIfd = 0;
  for (const e of entries(r32(4))) { const tag = r16(e); if (tag === 0x0112) set(e, 1); if (tag === 0x8769) exifIfd = r32(e + 8); }
  for (const e of entries(exifIfd)) { const tag = r16(e); if (tag === 0xa002) set(e, W); if (tag === 0xa003) set(e, H); }
  return b;
}

// JPEG from the encoder + Exif (APP1) + ICC (APP2 chunks), placed right after SOI; the encoder's own APP0/APP1/APP2
// segments are left out. An Exif block over 65,527 bytes does not fit one APP1 segment and is not copied.
export function jpegWithMeta(jpg, tiff, icc) {
  if (jpg[0] !== 0xff || jpg[1] !== 0xd8) throw new HeicError('encode', { why: 'not a JPEG' });
  const segs = [];
  const seg = (marker, payload) => { const s = new Uint8Array(4 + payload.length); s[0] = 0xff; s[1] = marker; s[2] = (payload.length + 2) >> 8; s[3] = (payload.length + 2) & 255; s.set(payload, 4); segs.push(s); };
  const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  let exifKept = false;
  if (tiff && tiff.length + 6 <= 65533) { const p = new Uint8Array(6 + tiff.length); p.set(ascii('Exif\0\0')); p.set(tiff, 6); seg(0xe1, p); exifKept = true; }
  if (icc && icc.length) {
    const CH = 65519, n = Math.ceil(icc.length / CH);
    if (n <= 255) for (let i = 0; i < n; i++) { const part = icc.subarray(i * CH, (i + 1) * CH), p = new Uint8Array(14 + part.length); p.set(ascii('ICC_PROFILE\0')); p[12] = i + 1; p[13] = n; p.set(part, 14); seg(0xe2, p); }
  }
  // skip the encoder's APPn segments after SOI
  let o = 2;
  while (o + 4 <= jpg.length && jpg[o] === 0xff && jpg[o + 1] >= 0xe0 && jpg[o + 1] <= 0xef) o += 2 + u16(jpg, o + 2);
  return { bytes: new Blob([jpg.subarray(0, 2), ...segs, jpg.subarray(o)], { type: 'image/jpeg' }), exifKept };
}

// PNG from the encoder + eXIf and iCCP chunks before IDAT (the encoder's own iCCP/sRGB/gAMA/cHRM are left out when a
// profile is added, so the file does not name two colour spaces)
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (parts) => { let c = 0xffffffff; for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC[(c ^ p[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const t = Uint8Array.from(type, (c) => c.charCodeAt(0)), h = new Uint8Array(8), e = new Uint8Array(4); new DataView(h.buffer).setUint32(0, data.length); h.set(t, 4); new DataView(e.buffer).setUint32(0, crc32([t, data])); return [h, data, e]; };
export async function pngWithMeta(png, tiff, icc) {
  const add = [];
  if (icc && icc.length) { const z = new Uint8Array(await new Response(new Blob([icc]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()), d = new Uint8Array(5 + z.length); d.set(Uint8Array.from('ICC\0', (c) => c.charCodeAt(0))); d[4] = 0; d.set(z, 5); add.push(...chunk('iCCP', d)); }
  if (tiff) add.push(...chunk('eXIf', tiff));
  const out = [png.subarray(0, 8)];
  let o = 8, placed = false;
  while (o + 12 <= png.length) {
    const n = u32(png, o), id = fourcc(png, o + 4), end = o + 12 + n;
    if (!placed && (id === 'IDAT' || id === 'PLTE')) { out.push(...add); placed = true; }
    if (!(icc && /^(iCCP|sRGB|gAMA|cHRM)$/.test(id)) && !(tiff && id === 'eXIf')) out.push(png.subarray(o, end));
    o = end;
  }
  return new Blob(out, { type: 'image/png' });
}

// Exif orientation (IFD0 0x0112) of a TIFF block, 1 when there is none
export function orientationOf(t) {
  if (!t) return 1;
  const le = t[0] === 0x49, r16 = (o) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]), r32 = (o) => (le ? (t[o] | (t[o + 1] << 8) | (t[o + 2] << 16) | (t[o + 3] << 24)) >>> 0 : u32(t, o));
  const ifd = r32(4); if (ifd + 2 > t.length) return 1;
  for (let i = 0, n = r16(ifd); i < n && ifd + 14 + 12 * i <= t.length; i++) { const e = ifd + 2 + 12 * i; if (r16(e) === 0x0112) { const v = r16(e + 8); return v >= 1 && v <= 8 ? v : 1; } }
  return 1;
}
// Exif orientation as the turns and mirrors of geometry(): 2 left-right, 3 half turn, 4 top-bottom, 5 transpose,
// 6 quarter turn clockwise, 7 transverse, 8 quarter turn anti-clockwise
export const EXIF_OPS = { 1: [], 2: [{ op: 'mir', axis: 1 }], 3: [{ op: 'rot', k: 2 }], 4: [{ op: 'mir', axis: 0 }], 5: [{ op: 'rot', k: 1 }, { op: 'mir', axis: 0 }],
  6: [{ op: 'rot', k: 3 }], 7: [{ op: 'rot', k: 3 }, { op: 'mir', axis: 0 }], 8: [{ op: 'rot', k: 1 }] };
// Browsers differ in whether they turn a PNG or WebP by its Exif orientation (measured 2026-11-30: Chrome 143 turned
// PNG and not WebP, Chromium 128 neither). So this asks the browser: a 2 x 1 picture, red then blue, tagged "mirrored"
// (orientation 2), decoded once per format; blue on the left means the browser applied the tag.
const ORIENT2 = Uint8Array.of(0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 2, 0, 0, 0, 0, 0, 0);
function webpWithExif(enc, w, h, tiff) {
  const le = (n, k) => Array.from({ length: k }, (_, i) => (n >>> (8 * i)) & 255);
  const vp8x = Uint8Array.of(...Array.from('VP8X', (c) => c.charCodeAt(0)), ...le(10, 4), 0x08, 0, 0, 0, ...le(w - 1, 3), ...le(h - 1, 3));
  const ex = new Uint8Array(8 + tiff.length + (tiff.length & 1)); ex.set(Array.from('EXIF', (c) => c.charCodeAt(0))); ex.set(le(tiff.length, 4), 4); ex.set(tiff, 8);
  const body = enc.subarray(12), size = 4 + vp8x.length + body.length + ex.length;
  return new Blob([Uint8Array.of(...Array.from('RIFF', (c) => c.charCodeAt(0)), ...le(size, 4), ...Array.from('WEBP', (c) => c.charCodeAt(0))), vp8x, body, ex], { type: 'image/webp' });
}
const turnsCache = {};
export async function browserTurns(kind) {
  if (kind in turnsCache) return turnsCache[kind];
  let r = false;
  try {
    const [c, g] = makeCanvas(2, 1); g.fillStyle = '#f00'; g.fillRect(0, 0, 1, 1); g.fillStyle = '#00f'; g.fillRect(1, 0, 1, 1);
    const enc = new Uint8Array(await (await canvasToBlob(c, kind === 'png' ? 'image/png' : 'image/webp', 1)).arrayBuffer()); freeCanvas(c);
    let probe;
    if (kind === 'png') probe = await pngWithMeta(enc, ORIENT2, null);
    else if (kindOf(enc) === 'webp' && fourcc(enc, 12) !== 'VP8X') probe = webpWithExif(enc, 2, 1, ORIENT2);
    if (probe) {
      const bm = await createImageBitmap(probe), [c2, g2] = makeCanvas(1, 1, { willReadFrequently: true });
      g2.drawImage(bm, 0, 0); bm.close();
      const px = g2.getImageData(0, 0, 1, 1).data; freeCanvas(c2);
      r = px[2] > px[0];
    }
  } catch { r = false; }
  return (turnsCache[kind] = r);
}

// One file -> { blob, W, H, via, notes, exif } or HeicError / CanvasLimitError.
// via: 'browser' (createImageBitmap) or 'webcodecs' (platform HEVC decoder through WebCodecs).
// opts: { type: 'image/jpeg' | 'image/png', quality: 0..1, keep: 'noloc' | 'all' }
export async function convert(file, opts) {
  if (!file.size) throw new HeicError('empty');
  const b = new Uint8Array(await file.arrayBuffer());
  const kind = kindOf(b.subarray(0, 4096));
  if (!kind) throw new HeicError('unknown');
  if (kind === 'jpeg') throw new HeicError('isjpeg');
  const notes = [];
  // the container is read first; if this page cannot plan the picture, a browser that opens HEIC itself may still
  // (the reason is kept and given only if it does not)
  let h = null, plan = null, planError = null;
  if (kind === 'heic' || kind === 'heif') {
    try { h = readHeif(b); plan = planOf(h); } catch (e) { if (!(e instanceof HeicError)) throw e; planError = e; plan = null; }
    if (plan && (plan.extra.depth || plan.extra.burst || plan.extra.gain || plan.extra.stereo)) notes.push('extra');
  }
  let canvas = null, W = 0, H = 0, via = 'browser';
  // 1. the browser itself (Safari: HEIC; every current browser: AVIF, WebP, PNG)
  let bitmap = null;
  try { bitmap = await createImageBitmap(new Blob([b], { type: { heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', webp: 'image/webp', png: 'image/png', gif: 'image/gif' }[kind] })); } catch { bitmap = null; }
  try {
    if (bitmap) {
      // PNG and WebP: turned here by their Exif orientation unless the browser did it (HEIF and AVIF: irot and imir,
      // which the browser applies; their Exif orientation is not used)
      const o = kind === 'png' || kind === 'webp' ? orientationOf(exifOf(kind, b, null)) : 1;
      const geo = geometry({ w: bitmap.width, h: bitmap.height, ops: o > 1 && !(await browserTurns(kind)) ? EXIF_OPS[o] : [] });
      W = geo.W; H = geo.H;
      let g; [canvas, g] = makeCanvas(W, H);
      if (opts.type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); } // JPG has no transparency
      g.setTransform(...geo.M);
      g.drawImage(bitmap, 0, 0);
    } else if (plan) {
      // 2. the HEVC decoder of the device, through WebCodecs
      const s = await hevcSupported(plan);
      if (!s.ok) throw new HeicError('nodecoder', { why: s.why, depth: plan.depth });
      via = 'webcodecs';
      ({ canvas, W, H } = await decodeHeic(h, plan, s.config));
      if (plan.alpha) notes.push('alpha');
    } else throw planError || new HeicError('undecodable', { kind });
  } finally { if (bitmap) bitmap.close(); }
  try {
    const enc = new Uint8Array(await (await canvasToBlob(canvas, opts.type, opts.quality)).arrayBuffer());
    freeCanvas(canvas); canvas = null;
    let tiff = exifOf(kind, b, h); if (tiff) tiff = fixExif(tiff, W, H);
    // the ICC profile goes with pixels that are still in its colours: those from WebCodecs (drawn as the decoder gave
    // them; with the Display P3 test file they matched macOS ImageIO's decoding in P3). A picture the browser decoded
    // itself was drawn in sRGB (Chrome converts by the file's profile), so it gets none: the original profile would
    // then be applied twice.
    const icc = via === 'webcodecs' ? iccOf(kind, b, h) : null;
    let blob, exifKept = !!tiff;
    if (opts.type === 'image/jpeg') { const r = jpegWithMeta(enc, tiff, icc); blob = r.bytes; exifKept = r.exifKept && !!tiff; if (tiff && !r.exifKept) notes.push('exifbig'); } else blob = await pngWithMeta(enc, tiff, icc);
    let removed = 0;
    if (exifKept && opts.keep === 'noloc') {
      try {
        const r = await stripLocation(blob, opts.type === 'image/jpeg' ? 'x.jpg' : 'x.png');
        if (!r.unchanged) { blob = new Blob([r.blob], { type: opts.type }); removed = r.removed.length; }
      } catch (e) {
        // the location could not be taken out with certainty: the copy is saved without any Exif instead
        if (!(e instanceof LocError)) throw e;
        blob = opts.type === 'image/jpeg' ? jpegWithMeta(enc, null, icc).bytes : await pngWithMeta(enc, null, icc);
        exifKept = false; notes.push('exifdropped');
      }
    }
    return { blob, W, H, via, notes, exif: exifKept, removed, icc: !!icc, kind };
  } finally { if (canvas) freeCanvas(canvas); }
}
