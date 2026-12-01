// Builds one incremental update (ISO 32000-1 7.5.6): new objects, the changed
// page objects, a cross-reference section of the same kind as the newest one
// in the file, and a trailer that carries the previous trailer's entries.
import { PdfError, get, isName, raw } from './parse.js';
import { deflate, canDeflate } from './flate.js';
import { sniff, readJpeg, readPng } from './image.js';
import { LATIN_FONTS, encodeWinAnsi } from './text.js';
import { contentState, contentRefs, inverse, RESET_EXTGSTATE } from './content.js';

const SUBS = ['XObject', 'Font', 'ExtGState'];

const enc = new TextEncoder();
const MAX_COORD = 1e6;

export function fmt(n) {
  if (Object.is(n, -0)) n = 0;
  if (Number.isInteger(n)) return String(n);
  let s = n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  if (s === '-0') s = '0';
  return s;
}

// More digits, for an inverse matrix that must cancel the original exactly.
export function fmtExact(n) {
  if (!Number.isFinite(n) || Math.abs(n) > 1e9) throw new PdfError('content-unknown', 'transformation outside q is out of range');
  if (Object.is(n, -0)) n = 0;
  if (Number.isInteger(n)) return String(n);
  let s = n.toFixed(10).replace(/0+$/, '').replace(/\.$/, '');
  if (s === '-0') s = '0';
  return s;
}

class Bytes {
  constructor() { this.parts = []; this.length = 0; }
  push(x) {
    const u = typeof x === 'string' ? latin1Bytes(x) : x;
    this.parts.push(u);
    this.length += u.length;
    return this;
  }
  join() {
    const out = new Uint8Array(this.length);
    let p = 0;
    for (const u of this.parts) { out.set(u, p); p += u.length; }
    return out;
  }
}

function latin1Bytes(s) {
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255;
  return u;
}

const hex = (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');

function bad(msg, index) {
  return new PdfError('bad-item', index === undefined ? msg : `item ${index}: ${msg}`);
}

function num(v, what, i, min = -MAX_COORD, max = MAX_COORD) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad(`${what} must be a number from ${min} to ${max}`, i);
  return v;
}

function color(c, i) {
  if (c === undefined) return [0, 0, 0];
  if (!Array.isArray(c) || c.length !== 3) throw bad('color must be [r, g, b] with values 0..1', i);
  return c.map((v) => num(v, 'color', i, 0, 1));
}

// View space: origin at the top-left of the visible page as shown, x to the
// right, y down, in default user space units. Returns the matrix that maps
// view space to the page's default user space.
export function viewMatrix(box, rotate) {
  const [x0, y0, x1, y1] = box;
  switch (rotate) {
    case 90: return [0, 1, 1, 0, x0, y0];
    case 180: return [-1, 0, 0, 1, x1, y0];
    case 270: return [0, -1, -1, 0, x1, y1];
    default: return [1, 0, 0, -1, x0, y1];
  }
}

function fnv128(parts) {
  const h = [0x811c9dc5, 0x01000193 ^ 0x5bd1e995, 0x9e3779b9, 0x85ebca6b];
  for (const u of parts) {
    for (let i = 0; i < u.length; i++) {
      for (let k = 0; k < 4; k++) h[k] = Math.imul(h[k] ^ (u[i] + k), 0x01000193) >>> 0;
    }
  }
  const out = new Uint8Array(16);
  h.forEach((v, k) => { out[k * 4] = v >>> 24; out[k * 4 + 1] = (v >>> 16) & 255; out[k * 4 + 2] = (v >>> 8) & 255; out[k * 4 + 3] = v & 255; });
  return out;
}

export async function buildUpdate(d, items, options) {
  const L = d.limits;
  if (!Array.isArray(items) || items.length === 0) throw bad('items must be a non-empty array');
  if (items.length > L.maxItems) throw new PdfError('too-many-items', `more than ${L.maxItems} items`);
  if (d.encrypt) throw new PdfError('encrypted', 'encrypted files are not changed');
  if (d.signatures.docMDP === 1) throw new PdfError('certified-no-changes', 'the certifying signature allows no changes');

  let next = d.size;
  const alloc = () => next++;
  const objects = []; // { num, gen, bytes }
  const compress = options.compress !== false && canDeflate();

  // Output size limit: a multiple of (input + the data being added).
  let itemBytes = 0;
  {
    const seen = new Set();
    for (const it of items) {
      if (!it || typeof it !== 'object') continue;
      if (it.kind === 'image' && it.data instanceof Uint8Array && !seen.has(it.data)) { seen.add(it.data); itemBytes += it.data.length; }
      else if (it.kind === 'path' && Array.isArray(it.strokes)) for (const st of it.strokes) itemBytes += Array.isArray(st) ? st.length * 12 : 0;
      else if (it.kind === 'text' && typeof it.text === 'string') itemBytes += it.text.length * 2 + 64;
      else itemBytes += 64;
    }
  }
  const maxOut = L.maxOutputFactor * (d.bytes.length + itemBytes) + L.maxOutputExtraBytes;
  let outLen = d.bytes.length;
  const addObject = (n, gen, body) => {
    const b = new Bytes().push(`${n} ${gen} obj\n`);
    for (const x of body) b.push(x);
    b.push('\nendobj\n');
    outLen += b.length;
    if (outLen > maxOut) throw new PdfError('output-too-large', `the result would pass ${Math.round(maxOut)} bytes (limit: ${L.maxOutputFactor} x (input + added data) + ${L.maxOutputExtraBytes})`);
    objects.push({ num: n, gen, bytes: b.join() });
  };
  const addStream = async (n, dictBody, data, allowCompress = true) => {
    let payload = data;
    let filter = '';
    if (compress && allowCompress) {
      const z = await deflate(data);
      if (z) { payload = z; filter = ' /Filter /FlateDecode'; }
    }
    addObject(n, 0, [`<< ${dictBody}${filter} /Length ${payload.length} >>\nstream\n`, payload, '\nendstream']);
  };

  // Validate items and group them by page.
  const byPage = new Map();
  let pointsTotal = 0;
  items.forEach((it, i) => {
    if (!it || typeof it !== 'object') throw bad('not an object', i);
    if (!Number.isInteger(it.page) || it.page < 0 || it.page >= d.pages.length) throw bad(`page must be an index from 0 to ${d.pages.length - 1}`, i);
    if (!['image', 'path', 'text', 'check'].includes(it.kind)) throw bad('kind must be image, path, text or check', i);
    if (it.kind === 'path') {
      if (!Array.isArray(it.strokes) || it.strokes.length === 0) throw bad('strokes must be a non-empty array', i);
      for (const s of it.strokes) {
        if (!Array.isArray(s) || s.length < 2 || s.length % 2 !== 0) throw bad('each stroke is a flat [x0, y0, x1, y1, ...] list', i);
        pointsTotal += s.length / 2;
      }
      if (pointsTotal > L.maxPathPoints) throw new PdfError('too-many-points', `more than ${L.maxPathPoints} path points`);
    }
    if (!byPage.has(it.page)) byPage.set(it.page, []);
    byPage.get(it.page).push([it, i]);
  });

  // Shared resources.
  const images = new Map(); // data -> { num, alpha }
  const fonts = new Map(); // BaseFont -> num
  let pixels = 0;
  let needs14 = false;
  const imageObject = async (data, i) => {
    if (images.has(data)) return images.get(data).num;
    const kind = sniff(data);
    if (!kind) throw new PdfError('image-unsupported', `item ${i}: data is not PNG or JPEG`);
    const n = alloc();
    if (kind === 'jpeg') {
      const j = readJpeg(data);
      pixels += j.width * j.height;
      if (pixels > L.maxImagePixels) throw new PdfError('image-too-large', 'images have too many pixels in total');
      addObject(n, 0, [`<< /Type /XObject /Subtype /Image /Width ${j.width} /Height ${j.height} /ColorSpace /${j.colorSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.length} >>\nstream\n`, data, '\nendstream']);
    } else {
      const p = await readPng(data, L.maxImagePixels);
      pixels += p.width * p.height;
      if (pixels > L.maxImagePixels) throw new PdfError('image-too-large', 'images have too many pixels in total');
      let smask = '';
      if (p.alpha) {
        const m = alloc();
        needs14 = true;
        await addStream(m, `/Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceGray /BitsPerComponent 8`, p.alpha);
        smask = ` /SMask ${m} 0 R`;
      }
      await addStream(n, `/Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /${p.gray ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8${smask}`, p.color);
    }
    images.set(data, { num: n });
    return n;
  };
  const fontObject = (base) => {
    if (!fonts.has(base)) {
      const n = alloc();
      fonts.set(base, n);
      addObject(n, 0, [`<< /Type /Font /Subtype /Type1 /BaseFont /${base} /Encoding /WinAnsiEncoding >>`]);
    }
    return fonts.get(base);
  };

  // Read the graphics state stack of every page that changes; refuse a page
  // whose stack cannot be followed.
  const pageList = [...byPage.keys()].sort((x, y) => x - y);
  const states = new Map();
  const deadline = Date.now() + L.maxAppendMs;
  for (const pi of pageList) {
    const page = d.pages[pi];
    if (page.problem) throw new PdfError('page-unusable', `page ${pi}: ${page.problem}`);
    const cs = await contentState(d, page);
    if (cs.state === 'unknown') {
      const err = new PdfError('content-unknown', `page ${pi}: the graphics state at the end of its content cannot be followed (${cs.reason})`);
      err.detail = { page: pi, reason: cs.reason };
      throw err;
    }
    states.set(pi, cs);
    if (Date.now() > deadline) throw new PdfError('too-slow', `reading the pages took longer than ${L.maxAppendMs} ms`);
  }

  // Pages that share the same (possibly inherited) Resources share one new
  // Resources object, so the update grows with the number of distinct
  // resource dictionaries, not with the number of pages.
  const groups = new Map();
  const groupOf = async (page, pi) => {
    const r = page.resources;
    const key = r === undefined ? 'none' : r.t === 'ref' ? `ref ${r.n} ${r.g}` : r;
    if (groups.has(key)) return groups.get(key);
    const res = await d.resolveStrict(r, `Resources of page ${pi}`);
    const dict = res.t === 'dict' ? res : null;
    const subs = {};
    const taken = new Set();
    for (const k of SUBS) {
      const sv = dict ? await d.resolveStrict(get(dict, k), `${k} resources of page ${pi}`) : null;
      subs[k] = { dict: sv && sv.t === 'dict' ? sv : null, add: [] };
      if (subs[k].dict) for (const name of subs[k].dict.v.keys()) taken.add(name);
    }
    const g = { num: alloc(), dict, subs, taken, names: new Map(), counter: 0 };
    groups.set(key, g);
    return g;
  };
  const nameIn = (g, kind, onum, prefix) => {
    const k = `${kind} ${onum}`;
    if (!g.names.has(k)) {
      let n;
      do n = `${prefix}${++g.counter}`; while (g.taken.has(n));
      g.taken.add(n);
      g.names.set(k, n);
      g.subs[kind].add.push([n, onum]);
    }
    return g.names.get(k);
  };

  // Create the groups first so that names used by any page's content are
  // never given to new resources (content may name a resource that is
  // missing from its dictionary; a new resource with that name would draw).
  for (const pi of pageList) {
    const g = await groupOf(d.pages[pi], pi);
    for (const nm of states.get(pi).names) g.taken.add(nm);
  }

  const preNums = new Map(); // number of q -> stream object
  const preStream = async (count) => {
    if (!preNums.has(count)) {
      const n = alloc();
      preNums.set(count, n);
      await addStream(n, '', enc.encode('q\n'.repeat(count)), false);
    }
    return preNums.get(count);
  };
  let resetGs = 0;
  const resetGsObject = () => {
    if (!resetGs) {
      resetGs = alloc();
      addObject(resetGs, 0, [RESET_EXTGSTATE]);
    }
    return resetGs;
  };

  for (const pi of pageList) {
    const list = byPage.get(pi);
    const page = d.pages[pi];
    const cs = states.get(pi);
    const g = await groupOf(page, pi);

    let pre = null;
    const ops = ["\n"]; // starts on a new line, so it never runs into the stream before it
    // Close what the original left open (text objects, marked content,
    // compatibility sections, q), innermost first.
    const close = cs.close.length ? cs.close.join('\n') + '\n' : '';
    if (cs.minStrict === 0) {
      // q before the original; after closing its q, one more Q pops ours.
      pre = await preStream(1);
      ops.push(close, 'Q\nq\n');
    } else {
      // More Q than q: a leading q would be popped by the original. Undo its
      // transformation outside any q and reset the other parameters.
      ops.push(close);
      ops.push(`${inverse(cs.baseCTM).map(fmtExact).join(' ')} cm\n`);
      ops.push(`q /${nameIn(g, 'ExtGState', resetGsObject(), 'ApGS')} gs 1 w 0 J 0 j 10 M [] 0 d /RelativeColorimetric ri 0 Tc 0 Tw 100 Tz 0 TL 0 Ts 0 Tr\n`);
    }
    const M = viewMatrix(page.box, page.rotate);
    ops.push(`${M.map(fmt).join(' ')} cm\n`);
    for (const [it, i] of list) {
      if (it.kind === 'image') {
        const x = num(it.x, 'x', i), y = num(it.y, 'y', i);
        const w = num(it.width, 'width', i, 0), h = num(it.height, 'height', i, 0);
        const onum = await imageObject(it.data, i);
        ops.push(`q ${fmt(w)} 0 0 ${fmt(-h)} ${fmt(x)} ${fmt(y + h)} cm /${nameIn(g, 'XObject', onum, 'ApIm')} Do Q\n`);
      } else if (it.kind === 'path' || it.kind === 'check') {
        const c = color(it.color, i);
        let strokes;
        let lw;
        if (it.kind === 'path') {
          lw = num(it.width, 'width', i, 0, 1000);
          strokes = it.strokes.map((st) => st.map((v) => num(v, 'point', i)));
        } else {
          const x = num(it.x, 'x', i), y = num(it.y, 'y', i);
          const w = num(it.width, 'width', i, 0), h = num(it.height, 'height', i, 0);
          lw = it.lineWidth === undefined ? Math.min(w, h) * 0.12 : num(it.lineWidth, 'lineWidth', i, 0, 1000);
          strokes = [[x + 0.12 * w, y + 0.52 * h, x + 0.4 * w, y + 0.8 * h, x + 0.88 * w, y + 0.18 * h]];
        }
        const sb = [`q ${fmt(lw)} w 1 J 1 j ${c.map(fmt).join(' ')} RG\n`];
        for (const st of strokes) {
          sb.push(`${fmt(st[0])} ${fmt(st[1])} m`);
          if (st.length === 2) sb.push(` ${fmt(st[0])} ${fmt(st[1])} l`);
          for (let k = 2; k < st.length; k += 2) sb.push(` ${fmt(st[k])} ${fmt(st[k + 1])} l`);
          sb.push('\n');
        }
        sb.push('S Q\n');
        ops.push(sb.join(''));
      } else if (it.kind === 'text') {
        const font = it.font === undefined ? 'Helvetica' : it.font;
        if (!LATIN_FONTS.includes(font)) throw new PdfError('font-unsupported', `item ${i}: font must be one of ${LATIN_FONTS.join(', ')}`);
        if (typeof it.text !== 'string' || it.text.length === 0) throw bad('text must be a non-empty string', i);
        if (it.text.length > L.maxTextChars) throw new PdfError('text-too-long', `item ${i}: more than ${L.maxTextChars} characters`);
        const e = encodeWinAnsi(it.text);
        if (e.bad) {
          const err = new PdfError('text-unsupported-char', `item ${i}: character U+${e.bad.codePoint.toString(16).toUpperCase().padStart(4, '0')} at ${e.bad.index} is not in the standard Latin fonts; draw this text as an image`);
          err.detail = { item: i, char: e.bad.char, index: e.bad.index };
          throw err;
        }
        const x = num(it.x, 'x', i), y = num(it.y, 'y', i);
        const size = num(it.size, 'size', i, 0.1, 1000);
        const c = color(it.color, i);
        const fname = nameIn(g, 'Font', fontObject(font), 'ApF');
        ops.push(`BT /${fname} ${fmt(size)} Tf ${c.map(fmt).join(' ')} rg 1 0 0 -1 ${fmt(x)} ${fmt(y)} Tm <${hex(e.bytes)}> Tj ET\n`);
      }
    }
    ops.push('Q\n');
    const postNum = alloc();
    await addStream(postNum, '', enc.encode(ops.join('')));

    const orig = (await contentRefs(d, page)).map(raw);
    const pb = new Bytes().push('<<');
    for (const key of page.dict.keys) {
      if (key.v === 'Contents' || key.v === 'Resources') continue;
      pb.push(raw(key)).push(' ').push(raw(page.dict.v.get(key.v))).push('\n');
    }
    pb.push('/Contents [');
    if (pre !== null) pb.push(`${pre} 0 R `);
    for (const o of orig) pb.push(o).push(' ');
    pb.push(`${postNum} 0 R]\n/Resources ${g.num} 0 R\n>>`);
    addObject(page.ref.n, page.ref.g, [pb.join()]);
  }

  // One new Resources object per group: the original entries byte for byte,
  // with XObject, Font and ExtGState extended by the new names.
  for (const g of groups.values()) {
    const subBody = (k) => {
      const sb = new Bytes().push('<<');
      if (g.subs[k].dict) for (const key of g.subs[k].dict.keys) sb.push(raw(key)).push(' ').push(raw(g.subs[k].dict.v.get(key.v))).push('\n');
      for (const [nm, n] of g.subs[k].add) sb.push(`/${nm} ${n} 0 R\n`);
      return sb.push('>>').join();
    };
    const rb = new Bytes().push('<<');
    const written = new Set();
    if (g.dict) {
      for (const key of g.dict.keys) {
        if (SUBS.includes(key.v) && g.subs[key.v].add.length) {
          rb.push(raw(key)).push(' ').push(subBody(key.v)).push('\n');
          written.add(key.v);
        } else rb.push(raw(key)).push(' ').push(raw(g.dict.v.get(key.v))).push('\n');
      }
    }
    for (const k of SUBS) if (g.subs[k].add.length && !written.has(k)) rb.push(`/${k} `).push(subBody(k)).push('\n');
    rb.push('>>');
    addObject(g.num, 0, [rb.join()]);
  }

  // Soft masks need PDF 1.4 (ISO 32000-1 11.6.5.3); raise the catalog Version
  // (7.7.2) only when the file says it is older.
  if (needs14 && Math.max(d.headerVersion, d.catalogVersion) < 14 && d.rootRef && d.rootRef.t === 'ref') {
    const cb = new Bytes().push('<<');
    for (const key of d.root.keys) {
      if (key.v === 'Version') continue;
      cb.push(raw(key)).push(' ').push(raw(d.root.v.get(key.v))).push('\n');
    }
    cb.push('/Version /1.4\n>>');
    addObject(d.rootRef.n, d.rootRef.g, [cb.join()]);
  }

  return assemble(d, objects, alloc, compress);
}

const STREAM_ONLY = new Set(['Type', 'Size', 'Index', 'Prev', 'W', 'Filter', 'DecodeParms', 'Length', 'F', 'FFilter', 'FDecodeParms', 'DL', 'XRefStm', 'ID']);
const TABLE_SKIP = new Set(['Size', 'Prev', 'XRefStm', 'ID']);

async function assemble(d, objects, alloc, compress) {
  const orig = d.bytes;
  const out = new Bytes().push(orig);
  const last = orig[orig.length - 1];
  if (last !== 10 && last !== 13) out.push('\n');
  const offsets = new Map();
  for (const o of objects) {
    offsets.set(o.num, { off: out.length, gen: o.gen });
    out.push(o.bytes);
  }

  // Trailer entries carried over from the newest trailer (7.5.6).
  const tb = new Bytes();
  const skip = d.latestKind === 'stream' ? STREAM_ONLY : TABLE_SKIP;
  const seen = new Set();
  for (const key of d.trailer.keys) {
    if (skip.has(key.v)) continue;
    seen.add(key.v);
    tb.push(raw(key)).push(' ').push(raw(d.trailer.v.get(key.v))).push('\n');
  }
  for (const [k, v] of [['Root', d.rootRef], ['Info', d.infoRef]]) {
    if (!seen.has(k) && v) tb.push(`/${k} `).push(raw(v)).push('\n');
  }
  const idv = d.idVal;
  if (idv) {
    if (idv.t === 'arr' && idv.v.length === 2 && idv.v[0].t === 'str') {
      const fresh = fnv128([idv.v[0].v, ...objects.map((o) => o.bytes)]);
      tb.push('/ID [').push(raw(idv.v[0])).push(` <${hex(fresh)}>]\n`);
    } else tb.push('/ID ').push(raw(idv)).push('\n');
  }

  const prev = d.startxref;
  if (d.latestKind === 'stream') {
    const xnum = alloc();
    const xoff = out.length;
    offsets.set(xnum, { off: xoff, gen: 0 });
    const nums = [...offsets.keys()].sort((a, b) => a - b);
    const maxOff = Math.max(...[...offsets.values()].map((e) => e.off));
    let ow = 1;
    while (maxOff >= 2 ** (8 * ow)) ow++;
    const rowLen = 1 + ow + 2;
    const data = new Uint8Array(nums.length * rowLen);
    const index = [];
    nums.forEach((n, i) => {
      const e = offsets.get(n);
      const p = i * rowLen;
      data[p] = 1;
      for (let k = 0; k < ow; k++) data[p + 1 + k] = Math.floor(e.off / 2 ** (8 * (ow - 1 - k))) & 255;
      data[p + 1 + ow] = (e.gen >> 8) & 255;
      data[p + 2 + ow] = e.gen & 255;
      if (i > 0 && nums[i - 1] === n - 1) index[index.length - 1]++;
      else index.push(n, 1);
    });
    let payload = data;
    let filter = '';
    if (compress) {
      const z = await deflate(data);
      if (z) { payload = z; filter = '/Filter /FlateDecode '; }
    }
    const size = Math.max(d.size, xnum + 1);
    const idx = [];
    for (let i = 0; i < index.length; i += 2) idx.push(`${index[i]} ${index[i + 1]}`);
    out.push(`${xnum} 0 obj\n<< /Type /XRef /Size ${size} /Index [${idx.join(' ')}] /W [1 ${ow} 2] /Prev ${prev}\n`)
      .push(tb.join())
      .push(`${filter}/Length ${payload.length} >>\nstream\n`)
      .push(payload)
      .push(`\nendstream\nendobj\nstartxref\n${xoff}\n%%EOF\n`);
  } else {
    const xoff = out.length;
    const nums = [...offsets.keys()].sort((a, b) => a - b);
    const xb = new Bytes().push('xref\n');
    let i = 0;
    while (i < nums.length) {
      let j = i;
      while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
      xb.push(`${nums[i]} ${j - i + 1}\n`);
      for (let k = i; k <= j; k++) {
        const e = offsets.get(nums[k]);
        xb.push(`${String(e.off).padStart(10, '0')} ${String(e.gen).padStart(5, '0')} n \n`);
      }
      i = j + 1;
    }
    let size = d.size;
    for (const n of nums) size = Math.max(size, n + 1);
    out.push(xb.join())
      .push(`trailer\n<< /Size ${size} /Prev ${prev}\n`)
      .push(tb.join())
      .push(`>>\nstartxref\n${xoff}\n%%EOF\n`);
  }
  return out.join();
}
