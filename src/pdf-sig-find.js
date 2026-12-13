// Finding signature dictionaries in a PDF without checking them: the first part of PDF Signature Check's engine
// (src/pdf-sig.js, which imports it) and, on its own, the short look the PDF tools that save a new file take at a chosen
// file to say before Start that it holds digital signatures (src/pdf-sig-notice.js). A signature dictionary (ISO 32000-1
// 12.8.1) holds /ByteRange and /Contents; the byte range names offsets in the file as written, so the dictionary is
// written as plain bytes, not in a compressed object stream, and its names are not encrypted (7.6.1: the /Contents of a
// signature dictionary is not). So each place of the name /ByteRange is found by reading the file in slices, and the
// object around it is read to see that the name is a key of a dictionary (not words inside a page's text or a string).
//
//   countSignatures(blob, { signal, onProgress }) -> { n, maybe, over, read } (read: false when the file was not looked
//   at: empty, not a PDF, over LIMITS.file); n: dictionaries found (not those inside a stream's data); maybe: places that look like one (a byte range of
//   four whole numbers) whose object could not be read; over: more past LIMITS.signatures or LIMITS.places
import { Parser } from './pdf-append/parse.js';
import { LIMITS } from './pdf-sig-report.js';

const MiB = 1048576;
export const CHUNK = 8 * MiB;
const enc = new TextEncoder();
export const latin1 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return s; };
export const isDelim = (c) => c === undefined || c <= 32 || c === 0x2f || c === 0x5b || c === 0x5d || c === 0x3c || c === 0x3e || c === 0x28 || c === 0x29 || c === 0x7b || c === 0x7d || c === 0x25;
export const isDigit = (c) => c >= 48 && c <= 57;
// every place of pat in buf from `from`; TypedArray indexOf finds the first byte
export function findAll(buf, pat, from, to, cb) {
  const first = pat[0], n = pat.length, last = Math.min(to, buf.length) - n;
  for (let i = buf.indexOf(first, from); i !== -1 && i <= last; i = buf.indexOf(first, i + 1)) {
    let ok = true;
    for (let k = 1; k < n; k++) if (buf[i + k] !== pat[k]) { ok = false; break; }
    if (ok) cb(i);
  }
}
export const BYTERANGE = enc.encode('/ByteRange');
const STREAM = enc.encode('stream'), PDFHEAD = enc.encode('%PDF-'), ENDSTREAM = enc.encode('endstream'), LENGTH = enc.encode('/Length');
export const read = async (blob, a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());
// the places of /ByteRange (followed by a delimiter) in one slice: buf holds the slice from file offset p, `own` bytes
// of it and 16 of the next, so a name that starts in it is seen whole, with the byte after it
export function byteRangePlaces(buf, p, own, size, cb) {
  findAll(buf, BYTERANGE, 0, buf.length, (i) => {
    if (i >= own) return;
    if (i + 10 < buf.length ? !isDelim(buf[i + 10]) : p + i + 10 < size) return;
    cb(p + i);
  });
}

// ---------- one signature dictionary ----------
export const OBJ = /(\d{1,10})[\0\t\n\f\r ]+(\d{1,5})[\0\t\n\f\r ]+obj(?=[\0\t\n\f\r ()<>[\]{}/%]|$)/g;
// the dictionary holding the /ByteRange name at h: { dict, base (file offset of the window), objNum, arr } or
// { skip: why, arr? }. noneNear: the caller knows there is no "N G obj" in the 64 KiB before h (countSignatures), so
// that look is not made again; bare in the answer: that look found none
export async function dictAt(blob, h, size, { noneNear = false } = {}) {
  const head = await read(blob, h, Math.min(size, h + 4096));
  let arr;
  try { arr = new Parser(head, 10).parseValue(); } catch { return { skip: 'not-array' }; }
  if (arr.t !== 'arr') return { skip: 'not-array' };
  const nums = arr.v.map((x) => (x.t === 'num' ? x.v : NaN));
  // the object that holds this name: the nearest "N G obj" before it; only when there is none in the 64 KiB before it,
  // before the signature value the range names (a dictionary that puts a large /Contents first). The range is not
  // trusted for more: a copy of a dictionary elsewhere in the file names the original's value.
  const near = async (low) => {
    const from = Math.max(0, low - 65536);
    const back = await read(blob, from, low);
    const text = latin1(back);
    OBJ.lastIndex = 0;
    let m, at = -1, num = 0;
    while ((m = OBJ.exec(text))) { if (m.index === 0 || !isDigit(back[m.index - 1])) { at = m.index; num = Number(m[1]); } }
    return at < 0 ? null : { from, at, num, text };
  };
  let o = noneNear ? null : await near(h);
  const bare = !o;
  if (!o && nums.length >= 2 && Number.isSafeInteger(nums[0] + nums[1])) { const g = nums[0] + nums[1]; if (g >= 0 && g < h && h - g <= LIMITS.contents + 65536) o = await near(g); }
  if (!o) return { skip: 'no-object', arr, bare };
  const { from, at, num, text } = o;
  const start = from + at;
  let end = Math.min(size, h + 65536);
  if (nums.length === 4 && nums.every(Number.isSafeInteger)) { const ge = nums[2]; if (ge > h && ge <= size && ge - h <= LIMITS.contents + 65536) end = Math.min(size, ge + 65536); }
  if (end - start > LIMITS.contents + 3 * 65536) return { skip: 'too-large', arr, bare };
  const win = await read(blob, start, end);
  const p = new Parser(win, m0len(text, at));
  let top;
  try { top = p.parseValue(); } catch (e) {
    if (e && e.code === 'too-large') return { skip: 'too-large', arr, bare };
    // a /Contents string still open where the bytes read end: a value longer than this page reads
    if (end < size) { const wt = latin1(win), ci = wt.lastIndexOf('/Contents'); if (ci >= 0) { const lt = wt.slice(ci + 9).search(/\S/); if (lt >= 0 && wt[ci + 9 + lt] === '<' && wt.indexOf('>', ci + 10 + lt) < 0) return { skip: 'too-large', arr, bare }; } }
    return { skip: 'syntax', near: start, arr, bare };
  }
  const rel = h - start;
  const found = findDict(top, rel, 0);
  // not found at this place: when the object read reaches past it, a dictionary there names /ByteRange twice (the
  // parser keeps one of the keys); otherwise the name is not inside the object read
  // (start and end: where the object read starts and its first value ends, for countSignatures)
  if (!found) { const any = p.pos > rel ? findDict(top, -1, 0, true) : null; return { skip: 'not-in-dict', dup: any ? start + any.s : -1, arr, start, end: start + p.pos, bare }; }
  return { dict: found, base: start, objNum: num, arr, bare };
}
const m0len = (text, at) => { OBJ.lastIndex = at; const m = OBJ.exec(text); return m ? m[0].length : 0; };
// the dictionary whose /ByteRange key is at rel (any: the first dictionary with /ByteRange and /Contents)
function findDict(o, rel, depth, any = false) {
  if (!o || depth > 8) return null;
  if (o.t === 'dict') {
    if (o.v.has('ByteRange')) {
      const k = o.keys.find((x) => x.v === 'ByteRange');
      if (any ? o.v.has('Contents') : k && k.s === rel) return o;
    }
    for (const v of o.v.values()) { const f = findDict(v, rel, depth + 1, any); if (f) return f; }
  } else if (o.t === 'arr') for (const v of o.v) { const f = findDict(v, rel, depth + 1, any); if (f) return f; }
  return null;
}

// ---------- the short look: how many signature dictionaries ----------
const fourWhole = (arr) => !!arr && arr.t === 'arr' && arr.v.length === 4 && arr.v.every((x) => x.t === 'num' && Number.isSafeInteger(x.v) && x.v >= 0);
export async function countSignatures(blob, { signal = null, onProgress = () => {} } = {}) {
  const size = blob.size, none = { n: 0, maybe: 0, over: 0, read: false };
  const stopped = () => !!(signal && signal.aborted);
  if (stopped()) return null;
  if (size === 0 || size > LIMITS.file) return none;
  if (latin1(await read(blob, 0, Math.min(size, 1024))).indexOf('%PDF-') < 0) return none;
  // A place inside the data of a stream (a file attached in the PDF that is itself signed, written without
  // compression: the attachment's signature, not this file's) is not counted, only when the stream's bounds are sure:
  // the keyword "stream" right after a dictionary's ">>" (and spaces) and before an end of line, a direct "/Length N"
  // in the 1 KiB before it (the last one; not /Length1..3, not "N G R"), and "endstream" right at the end of those N
  // bytes (after at most 4 spaces or ends of line), and data that starts with "%PDF-" (an attached PDF; a signature
  // dictionary written in other data is counted, as PDF Signature Check reads it). Then the N bytes are passed over.
  // Anything else (a length that is a reference or does not end where it says, words like ">> stream" in a string or
  // a comment, data of another kind) leaves the places
  // counted: a warning too many rather than one missed. The bytes are those of the slices already read (each read
  // 1 KiB earlier), and 5 or 13 more read where a stream's data starts or ends past its slice.
  // PDF Signature Check (src/pdf-sig.js) reads every place as before.
  const places = [];
  let over = 0, skip = -1; // skip: the end of the data of the last sure stream (places before it are in it)
  const ws = (c) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0;
  // the end of the data of the stream whose keyword is at all[i] (all: the file from offset q), or -1 when not sure
  const sureEnd = async (all, q, i) => {
    let k = i - 1;
    while (k >= 0 && ws(all[k])) k--;
    if (!(k >= 1 && all[k] === 0x3e && all[k - 1] === 0x3e)) return -1;
    let len = -1;
    findAll(all, LENGTH, Math.max(0, i - 1024), i, (j) => {
      let e = j + 7;
      if (!isDelim(all[e])) return; // /Length1, /Length2, /Length3 of a font
      while (e < i && ws(all[e])) e++;
      let v = 0, d = 0;
      while (e < i && isDigit(all[e]) && d < 16) { v = v * 10 + all[e] - 48; e++; d++; }
      if (!d || !isDelim(all[e])) { len = -1; return; }
      let f = e; while (f < i && ws(all[f])) f++;
      let g = f; while (g < i && isDigit(all[g])) g++;
      if (g > f) { let r = g; while (r < i && ws(all[r])) r++; if (r > g && all[r] === 0x52 && isDelim(all[r + 1])) { len = -1; return; } } // N G R
      len = v;
    });
    if (len < 0) return -1;
    let s = i + 6;
    if (all[s] === 0x0d && all[s + 1] === 0x0a) s += 2; else s += 1;
    // only an attached PDF: the data starts with "%PDF-"
    const head = s + 5 <= all.length ? all.subarray(s, s + 5) : await read(blob, q + s, Math.min(size, q + s + 5));
    for (let x = 0; x < 5; x++) if (head[x] !== PDFHEAD[x]) return -1;
    const end = q + s + len;
    if (!Number.isSafeInteger(end) || end + 9 > size) return -1;
    const tail = end + 13 <= q + all.length ? all.subarray(end - q, end - q + 13) : await read(blob, end, Math.min(size, end + 13));
    let t = 0;
    while (t < 4 && ws(tail[t])) t++;
    for (let x = 0; x < 9; x++) if (tail[t + x] !== ENDSTREAM[x]) return -1;
    return end;
  };
  for (let p = 0; p < size; p += CHUNK) {
    if (stopped()) return null;
    const own = Math.min(size, p + CHUNK) - p, q = Math.max(0, p - 1024), back = p - q;
    const all = await read(blob, q, Math.min(size, p + CHUNK + 16)), buf = all.subarray(back);
    const keys = []; // offsets in all of "stream" (not "endstream") followed by an end of line
    findAll(all, STREAM, back, all.length, (i) => {
      if (i - back >= own) return;
      if (i >= 3 && all[i - 3] === 0x65 && all[i - 2] === 0x6e && all[i - 1] === 0x64) return; // "end"
      if (all[i + 6] === 0x0a || all[i + 6] === 0x0d) keys.push(i);
    });
    const found = [];
    byteRangePlaces(buf, p, own, size, (at) => found.push(at));
    let m = 0;
    const keysBefore = async (to) => {
      for (; m < keys.length && q + keys[m] < to; m++) {
        if (q + keys[m] < skip) continue; // a keyword inside a sure stream's data
        const e = await sureEnd(all, q, keys[m]);
        if (e > 0) skip = e;
      }
    };
    for (const at of found) {
      await keysBefore(at);
      if (at < skip) continue;
      if (places.length < LIMITS.places) places.push(at); else over++;
    }
    await keysBefore(Infinity);
    onProgress({ done: p + own, total: size });
  }
  // the dictionaries PDF Signature Check makes cards of (src/pdf-sig.js checkPdf: the same reading, and a dictionary
  // met twice counted once); a place whose object cannot be read counts as "may" only when what follows the name is a
  // byte range of four whole numbers
  // Many places in the data of one stream (a page's text that holds the words thousands of times): each would look back
  // up to 64 KiB for its object, a cost of places x 64 KiB. Two things learnt at one place are used at the next when no
  // "N G obj" is written between them (only those bytes are read): (1) a place after the end of the first value of the
  // object read for the earlier one, within 64 KiB of that object, has the same object and is not a key of it — dictAt
  // would say 'not-in-dict' again, so it is passed over; (2) no "N G obj" in the 64 KiB before the earlier place means
  // none in the 64 KiB before this one, so dictAt does not look again (tests/pdf-sig-notice.mjs: the same counts as
  // without, time in step with the places).
  const starts = new Set();
  let n = 0, maybe = 0, past = null, bare = -1;
  const noObj = async (from, to) => { OBJ.lastIndex = 0; return !OBJ.test(latin1(await read(blob, Math.max(0, from), to))); };
  for (const h of places) {
    if (stopped()) return null;
    if (n >= LIMITS.signatures) { over++; continue; }
    if (past && h >= past.end && h - past.start < 65536 - 64 && await noObj(Math.max(past.start + 1, past.h - 32), h)) { past.h = h; continue; }
    const noneNear = bare >= 0 && h - bare < 65536 && await noObj(bare - 32, h);
    const d = await dictAt(blob, h, size, { noneNear });
    past = d.skip === 'not-in-dict' && d.dup < 0 && d.end <= h ? { start: d.start, end: d.end, h } : null;
    bare = d.bare ? h : -1;
    if (d.skip) {
      if ((d.skip === 'syntax' || d.skip === 'too-large') && fourWhole(d.arr)) maybe++;
      continue;
    }
    const start = d.base + d.dict.s;
    if (starts.has(start)) continue;
    starts.add(start); n++;
  }
  return { n, maybe, over, read: true };
}
