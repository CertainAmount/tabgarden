// Fix ZIP File Names: reads the headers of a ZIP file and writes a copy in which the entry names are UTF-8 in
// Unicode NFC with the UTF-8 flag (general purpose bit 11) set, optionally without the macOS extras (__MACOSX/,
// ._ files, .DS_Store). The compressed data of every entry is not read or changed: the copy is the new headers
// plus slices of the original file. Written from the PKWARE APPNOTE (6.3.10): 4.3.7 local file header, 4.3.12
// central directory header, 4.3.14-4.3.16 ZIP64 end records, 4.4.4 bit 11, 4.5.3 ZIP64 extra field, 4.6.9 Info-ZIP
// Unicode Path extra field, appendix D (bit 11 off: the original IBM PC code page, CP437).
// No DOM here: the page (src/tools/fix-zip-file-names.js) and the Node tests (tests/zip-names.mjs) both use it.

export class ZipError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}

// A source is { size, read(offset, length) -> Promise<Uint8Array> }. fileSource wraps a File or Blob; only the
// parts asked for are read, through a small window so the many local headers of a ZIP of small files take few reads.
export function fileSource(blob) {
  let win = null, winAt = 0;
  return {
    size: blob.size,
    async read(off, len, ahead = 0) {
      if (off < 0 || len < 0 || off + len > blob.size) throw new ZipError('cut');
      if (win && off >= winAt && off + len <= winAt + win.length) return win.subarray(off - winAt, off - winAt + len);
      const end = Math.min(blob.size, off + Math.max(len, ahead));
      const b = new Uint8Array(await blob.slice(off, end).arrayBuffer());
      if (ahead) { win = b; winAt = off; }
      return b.subarray(0, len);
    },
  };
}
export const bytesSource = (u8) => ({ size: u8.length, async read(off, len) { if (off < 0 || len < 0 || off + len > u8.length) throw new ZipError('cut'); return u8.subarray(off, off + len); } });

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u64 = (b, o) => { const v = u32(b, o) + u32(b, o + 4) * 0x100000000; if (u32(b, o + 4) >= 0x200000) throw new ZipError('unsupported', { why: 'a size or offset above 8 PiB' }); return v; };
const put16 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; };
const put32 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255; };
const put64 = (b, o, v) => { put32(b, o, v % 0x100000000); put32(b, o + 4, Math.floor(v / 0x100000000)); };
const SIG_LOCAL = 0x04034b50, SIG_CENTRAL = 0x02014b50, SIG_END = 0x06054b50, SIG_END64 = 0x06064b50, SIG_LOC64 = 0x07064b50;
export const MAX_CD = 256 << 20; // the central directory is read in one piece; real archives with a million entries stay under this
export const MAX_ENTRIES = 200000; // review 2026-11-30: 300,000 entries took about 3.0 GB in Chromium; 70,001 took 895-995 MiB here

let CRC_TABLE;
export function crc32(b) {
  if (!CRC_TABLE) { CRC_TABLE = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; } }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// extra fields: [{ id, data }] or null when the bytes do not split into well-formed fields (then they are kept as they are)
function splitExtra(b) {
  const out = [];
  for (let o = 0; o < b.length;) {
    if (o + 4 > b.length) return null;
    const id = u16(b, o), n = u16(b, o + 2);
    if (o + 4 + n > b.length) return null;
    out.push({ id, data: b.subarray(o + 4, o + 4 + n), raw: b.subarray(o, o + 4 + n) });
    o += 4 + n;
  }
  return out;
}

// ---------- reading ----------
export async function readZip(src) {
  const size = src.size;
  if (!size) throw new ZipError('empty');
  if (size < 22) throw new ZipError('notzip');
  // end of central directory: the last signature whose comment reaches exactly to the end of the file
  const tailLen = Math.min(size, 22 + 65535 + 20);
  const tail = await src.read(size - tailLen, tailLen);
  let at = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (u32(tail, i) === SIG_END && i + 22 + u16(tail, i + 20) === tail.length) { at = i; break; }
  if (at < 0) {
    for (let i = tail.length - 22; i >= 0; i--) if (u32(tail, i) === SIG_END) { at = i; break; }
    if (at < 0) throw new ZipError(u32(tail.length >= 4 ? await src.read(0, 4) : tail, 0) === SIG_LOCAL ? 'cut' : 'notzip');
    throw new ZipError('cut'); // an end record whose comment does not end the file: cut or with data appended
  }
  const endAt = size - tailLen + at;
  const end = tail.subarray(at, at + 22);
  const eocd = { disk: u16(end, 4), cdDisk: u16(end, 6), nDisk: u16(end, 8), n: u16(end, 10), cdSize: u32(end, 12), cdOff: u32(end, 16), comment: tail.slice(at + 22, at + 22 + u16(end, 20)), raw: end.slice() };
  let n = eocd.n, cdSize = eocd.cdSize, cdOff = eocd.cdOff, z64 = null, cdEndLimit = endAt;
  if (at >= 20 && u32(tail, at - 20) === SIG_LOC64) {
    const loc = tail.subarray(at - 20, at);
    const z64Off = u64(loc, 8), disks = u32(loc, 16);
    if (u32(loc, 4) !== 0 || disks > 1) throw new ZipError('split');
    if (z64Off + 56 > endAt - 20) throw new ZipError('broken', { why: 'ZIP64 end record outside the file' });
    const r = await src.read(z64Off, 56);
    if (u32(r, 0) !== SIG_END64) throw new ZipError('broken', { why: 'ZIP64 end record not where it is said to be' });
    if (u32(r, 16) !== 0 || u32(r, 20) !== 0) throw new ZipError('split');
    z64 = { at: z64Off, madeBy: u16(r, 12), needed: u16(r, 14) };
    n = u64(r, 32); cdSize = u64(r, 40); cdOff = u64(r, 48); cdEndLimit = z64Off;
    if (u64(r, 24) !== n) throw new ZipError('split');
  } else {
    if (eocd.disk !== 0 || eocd.cdDisk !== 0 || eocd.nDisk !== eocd.n) throw new ZipError('split');
    if (eocd.n === 0xffff || eocd.cdSize === 0xffffffff || eocd.cdOff === 0xffffffff) throw new ZipError('broken', { why: 'ZIP64 values without a ZIP64 end record' });
  }
  if (cdOff + cdSize > cdEndLimit) throw new ZipError('broken', { why: 'the central directory runs past the end record' });
  if (cdOff + cdSize !== cdEndLimit) throw new ZipError('unsupported', { why: 'data between the central directory and the end record, or a file with data put in front of the ZIP' });
  if (cdSize > MAX_CD || n > MAX_ENTRIES) throw new ZipError('unsupported', { why: `more than ${MAX_ENTRIES.toLocaleString('en-US')} entries or a central directory over ${MAX_CD / 1048576} MiB` });
  if (n * 46 > cdSize) throw new ZipError('broken', { why: 'more entries counted than the central directory holds' });
  const cd = await src.read(cdOff, cdSize);
  const entries = [];
  let o = 0;
  for (let i = 0; i < n; i++) {
    if (o + 46 > cd.length || u32(cd, o) !== SIG_CENTRAL) throw new ZipError('broken', { why: 'a central directory entry is missing or damaged' });
    const nl = u16(cd, o + 28), xl = u16(cd, o + 30), cl = u16(cd, o + 32);
    if (o + 46 + nl + xl + cl > cd.length) throw new ZipError('broken', { why: 'a central directory entry runs past its end' });
    const e = {
      index: i, fixed: cd.slice(o, o + 46), flags: u16(cd, o + 8), method: u16(cd, o + 10), crc: u32(cd, o + 16),
      csize: u32(cd, o + 20), usize: u32(cd, o + 24), disk: u16(cd, o + 34), localOffset: u32(cd, o + 42),
      raw: cd.slice(o + 46, o + 46 + nl), cdExtra: cd.slice(o + 46 + nl, o + 46 + nl + xl), comment: cd.slice(o + 46 + nl + xl, o + 46 + nl + xl + cl),
    };
    // ZIP64 extra field: the 64-bit values in this order, each only when its 32-bit field is all ones (APPNOTE 4.5.3)
    const ex = splitExtra(e.cdExtra);
    e.cdFields = ex;
    const f64 = ex && ex.find((x) => x.id === 1);
    e.z64 = null;
    if (e.usize === 0xffffffff || e.csize === 0xffffffff || e.localOffset === 0xffffffff || e.disk === 0xffff) {
      if (!f64) throw new ZipError('broken', { why: 'ZIP64 values without a ZIP64 extra field' });
      let p = 0; const d = f64.data; e.z64 = {};
      const take = (k) => { if (p + 8 > d.length) throw new ZipError('broken', { why: 'a ZIP64 extra field is too short' }); e.z64[k] = p; const v = u64(d, p); p += 8; return v; };
      if (e.usize === 0xffffffff) e.usize = take('usize');
      if (e.csize === 0xffffffff) e.csize = take('csize');
      if (e.localOffset === 0xffffffff) e.localOffset = take('offset');
      if (e.disk === 0xffff) { if (p + 4 > d.length) throw new ZipError('broken', { why: 'a ZIP64 extra field is too short' }); e.disk = u32(d, p); }
    }
    if (e.disk !== 0) throw new ZipError('split');
    if (e.flags & 0x40 || e.flags & 0x2000) throw new ZipError('unsupported', { why: 'strong encryption' });
    if (e.method === 99) throw new ZipError('unsupported', { why: 'AES encryption' });
    const upath = ex && ex.find((x) => x.id === 0x7075);
    e.unicodePath = null;
    if (upath && upath.data.length >= 5 && upath.data[0] === 1 && u32(upath.data, 1) === crc32(e.raw)) {
      try { e.unicodePath = new TextDecoder('utf-8', { fatal: true }).decode(upath.data.subarray(5)); } catch { /* ignored like a wrong CRC */ }
    }
    entries.push(e);
    o += 46 + nl + xl + cl;
  }
  if (o !== cd.length) throw new ZipError('broken', { why: 'fewer entries counted than the central directory holds' });
  // local headers, in file order; each entry's span reaches to the next local header (or the central directory),
  // so a data descriptor after the data is carried along
  const order = entries.slice().sort((a, b) => a.localOffset - b.localOffset);
  for (let k = 0; k < order.length; k++) {
    const e = order[k], next = k + 1 < order.length ? order[k + 1].localOffset : cdOff;
    if (k + 1 < order.length && next === e.localOffset) throw new ZipError('broken', { why: 'two entries share the same data' });
    if (e.localOffset + 30 > next) throw new ZipError('broken', { why: 'a local header is missing or overlaps the next one' });
    const h = await src.read(e.localOffset, 30, next - e.localOffset < 256 << 10 ? 256 << 10 : 0); // small entries: one read covers the next headers too
    if (u32(h, 0) !== SIG_LOCAL) throw new ZipError('broken', { why: 'a local header is not where the central directory says' });
    const fixed = h.slice(0, 30), nl = u16(fixed, 26), xl = u16(fixed, 28);
    e.dataStart = e.localOffset + 30 + nl + xl;
    if (e.dataStart + e.csize > next) throw new ZipError('broken', { why: 'an entry runs into the next one' });
    e.localFixed = fixed;
    e.localExtra = (await src.read(e.localOffset + 30 + nl, xl)).slice();
    e.spanEnd = next;
  }
  const firstLocal = order.length ? order[0].localOffset : cdOff;
  return { size, entries, order, cdOff, cdSize, z64, eocd, prefix: firstLocal };
}

// ---------- names ----------
export const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
// the encodings offered for names without the UTF-8 flag; id -> TextDecoder label (cp437 is decoded here)
export const ENCODINGS = ['utf-8', 'euc-kr', 'shift_jis', 'gbk', 'big5', 'ibm866', 'cp437'];
const LABEL = { 'utf-8': 'utf-8', 'euc-kr': 'euc-kr', shift_jis: 'shift_jis', gbk: 'gb18030', big5: 'big5', ibm866: 'ibm866' };
const ascii = (b) => { for (let i = 0; i < b.length; i++) if (b[i] > 127) return false; return true; };
const decoders = {};
// Node's ICU decoder for euc-kr knows only EUC-KR, not the CP949 extension that browsers (WHATWG) decode, so the
// Node tests put in a table decoder for it; the page uses the browser's own
export const setDecoder = (enc, d) => { decoders[enc] = d; };
export function decodeAs(b, enc) {
  if (enc === 'cp437') { let s = ''; for (const c of b) s += c < 128 ? String.fromCharCode(c) : CP437[c - 128]; return s; }
  try { return (decoders[enc] ||= new TextDecoder(LABEL[enc], { fatal: true })).decode(b); } catch { return null; }
}
const validUtf8 = (b) => decodeAs(b, 'utf-8') !== null;

// How well a set of names fits each legacy encoding. All six are compared in one frame (review 2026-11-30: comparing
// the two-byte ones first sent Western and Russian names to them, since CP437 ü, é and CP866 letters followed by an
// ASCII letter are valid two-byte codes). Per name:
// - an encoding that cannot decode it, or whose result holds C1 controls (U+0080-U+009F), U+FFFD or private-use
//   characters, is ruled out for the whole ZIP;
// - every character outside ASCII scores: +1 when it is a common letter of that encoding's language (Hangul syllables
//   of KS X 1001, with the CP949 extension syllables and Hanja at +0.5; kana, the symbol row with the long-vowel mark ー and JIS
//   level-1 kanji, level-2 at +0.5; GB2312 level-1 hanzi, level 2 at +0.5; the frequent Big5 hanzi; Cyrillic letters
//   for CP866; Latin letters with accents for CP437), 0 for other characters of that encoding, and -1 for half-width
//   katakana, box-drawing and other symbols in the single-byte code pages, full-width Latin letters, and any letter
//   that is not Latin standing right next to an ASCII letter (a Han character inside "M_ler" is not a name);
// - the name's score is the mean over those characters. The ZIP's score is the mean over its names.
// Ties go to the earlier one in ENCODINGS. It is a guess, shown for checking.
const BAD_CHAR = /[\u0080-\u009f\ufffd\ue000-\uf8ff]/;
const LATIN = /[\u00c0-\u024f]/, ASCII_LETTER = /[A-Za-z]/;
function charScore(enc, ch, bytes) {
  const u = ch.codePointAt(0);
  if (enc === 'cp437') return LATIN.test(ch) ? 1 : -1;
  if (enc === 'ibm866') return (u >= 0x410 && u <= 0x44f) || u === 0x401 || u === 0x451 ? 1 : -1;
  if (u >= 0xff01 && u <= 0xff5e && /[A-Za-z]/.test(String.fromCharCode(u - 0xfee0))) return -1; // full-width Latin
  if (u >= 0xff61 && u <= 0xff9f) return enc === 'shift_jis' && bytes.kanaOnly ? 0.25 : -1; // half-width katakana
  const [c, t] = bytes;
  if (enc === 'euc-kr') { if (u >= 0xac00 && u <= 0xd7a3) return c >= 0xb0 && c <= 0xc8 && t >= 0xa1 ? 1 : 0.5; return u >= 0x4e00 && u <= 0x9fff ? 0.5 : 0; }
  if (enc === 'shift_jis') {
    if ((u >= 0x3040 && u <= 0x30ff) || c === 0x81) return 1;
    if (u >= 0x4e00 && u <= 0x9fff) return (c << 8 | t) <= 0x9872 ? 1 : 0.5;
    return 0;
  }
  if (enc === 'gbk') { if (u >= 0x4e00 && u <= 0x9fff) return c >= 0xb0 && c <= 0xd7 && t >= 0xa1 ? 1 : c >= 0xd8 && c <= 0xf7 && t >= 0xa1 ? 0.5 : 0; return 0; }
  if (enc === 'big5') { if (u >= 0x4e00 && u <= 0x9fff) return c >= 0xa4 && c <= 0xc6 ? 1 : 0.5; return 0; }
  return 0;
}
const SINGLE = new Set(['ibm866', 'cp437']);
// score of one name, or null when the encoding cannot be right for it
function nameScore(b, enc) {
  const s = decodeAs(b, enc);
  if (s === null || BAD_CHAR.test(s)) return null;
  // walk the bytes alongside the characters to know each character's code (two bytes except ASCII, single-byte pages)
  const chars = [...s];
  // a Shift_JIS name whose every byte outside ASCII is one of A1-DF is all half-width katakana (ﾃｽﾄ.txt): those
  // count a little for Shift_JIS instead of against it (live site 2026-11-30: such names were guessed as Russian),
  // but only when the bytes cannot be read as pairs in EUC-KR or GBK: CP949 symbols such as ★ (A1 DA) and Hangul
  // such as 문서 are made of the same bytes and were right before (review 2026-11-30)
  const kanaOnly = enc === 'shift_jis' && b.every((x) => x < 0x80 || (x >= 0xa1 && x <= 0xdf)) && decodeAs(b, 'euc-kr') === null && decodeAs(b, 'gbk') === null;
  let i = 0, sum = 0, n = 0;
  for (let k = 0; k < chars.length; k++) {
    const ch = chars[k];
    const width = ch.codePointAt(0) < 0x80 ? 1 : SINGLE.has(enc) ? 1 : (enc === 'shift_jis' && b[i] >= 0xa1 && b[i] <= 0xdf) ? 1 : 2;
    const bytes = [b[i], b[i + 1]]; bytes.kanaOnly = kanaOnly; i += width;
    if (ch.codePointAt(0) < 0x80) continue;
    let v = charScore(enc, ch, bytes);
    const near = (chars[k - 1] && ASCII_LETTER.test(chars[k - 1])) || (chars[k + 1] && ASCII_LETTER.test(chars[k + 1]));
    if (near && !LATIN.test(ch)) v = -1;
    sum += v; n++;
  }
  return n ? sum / n : 0;
}
// A UTF-8 name cut off in the middle of its last character (a length limit cut the bytes, not the letters): the
// length of its valid part, or -1. Only the end may be broken: 1 to 3 bytes that start a longer UTF-8 sequence, and
// the valid part must hold at least 2 characters of 3 or more UTF-8 bytes (CJK, kana, Hangul): legacy bytes rarely
// form two of those by chance, while a short legacy name can look like a 2-byte character and a cut one (ﾃｽﾄ is
// C3 BD C4: ý and a cut start, review 2026-11-30).
export function cutUtf8(b) {
  if (validUtf8(b)) return -1;
  for (let k = 1; k <= 3 && k < b.length; k++) {
    const at = b.length - k, lead = b[at], need = lead >= 0xf0 && lead <= 0xf4 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc2 ? 2 : 0;
    if (lead >= 0xf5 || need <= k) continue;
    let rest = true; for (let j = at + 1; j < b.length; j++) if (b[j] < 0x80 || b[j] > 0xbf) rest = false;
    const head = b.subarray(0, at);
    if (rest && validUtf8(head) && [...decodeAs(head, 'utf-8')].filter((c) => c.codePointAt(0) >= 0x800).length >= 2) return at;
  }
  return -1;
}
// The cut-off names of a ZIP that also holds whole UTF-8 names outside ASCII, at least as many as its other names
// in an old code page: they are read as UTF-8 without their broken end (live site 2026-11-30: they were the only
// old names of their ZIP and were guessed as Russian). Without a whole UTF-8 name they stay with the guess.
function cutNames(entries) {
  const free = entries.filter((e) => !e.unicodePath && !ascii(e.raw));
  const whole = free.filter((e) => validUtf8(e.raw)).length;
  const cut = free.filter((e) => cutUtf8(e.raw) > 0);
  const other = free.length - whole - cut.length;
  return new Set(whole && whole >= other ? cut : []);
}
// the legacy encoding for the names that are neither ASCII nor UTF-8, with or without bit 11 (null when there are none)
const oldNames = (entries) => { const cut = cutNames(entries); return entries.filter((e) => !e.unicodePath && !ascii(e.raw) && !validUtf8(e.raw) && !cut.has(e)); };
export function guessLegacy(entries) {
  const names = oldNames(entries).map((e) => e.raw);
  if (!names.length) return null;
  let best = null, bestScore = -Infinity;
  for (const enc of ENCODINGS.slice(1)) {
    let sum = 0, ok = true;
    for (const b of names) { const v = nameScore(b, enc); if (v === null) { ok = false; break; } sum += v; }
    if (!ok) continue;
    const score = sum / names.length;
    if (score > bestScore + 1e-9) { best = enc; bestScore = score; }
  }
  return best || 'cp437';
}
// a valid UTF-8 name that is very likely meant as UTF-8: it has a character of three or more UTF-8 bytes (CJK,
// kana, Hangul). Short legacy names that happen to be valid UTF-8 decode to two-byte characters (크 -> ũ).
const strongUtf8 = (b) => { const s = decodeAs(b, 'utf-8'); return s !== null && [...s].some((c) => c.codePointAt(0) >= 0x800); };
export const hasC1 = (s) => /[\u0080-\u009f]/.test(s);

const JUNK = (name) => { const p = name.split('/'); const last = p[p.length - 1] || p[p.length - 2] || ''; return p[0] === '__MACOSX' || last.startsWith('._') || last === '.DS_Store'; };
// a name that would be unpacked outside the chosen folder, or that is not a plain relative path
export const unsafeName = (s) => /^[\\/]/.test(s) || /^[a-zA-Z]:/.test(s) || s.split(/[\\/]/).some((p) => p === '..') || /[\u0000]/.test(s);
const withNumber = (name, k) => {
  const dir = name.endsWith('/'), body = dir ? name.slice(0, -1) : name;
  const cut = body.lastIndexOf('/'), head = body.slice(0, cut + 1), last = body.slice(cut + 1);
  const dot = dir ? -1 : last.lastIndexOf('.');
  const stem = dot > 0 ? last.slice(0, dot) : last, ext = dot > 0 ? last.slice(dot) : '';
  return `${head}${stem} (${k})${ext}${dir ? '/' : ''}`;
};
const isDir = (e, name) => name.endsWith('/') && e.csize === 0;
// control characters and the Unicode direction controls: kept in the name, shown as visible marks (shownName)
const CONTROL = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
export const shownName = (s) => s == null ? s : s.replace(/[\u0000-\u001f]/g, (c) => String.fromCharCode(0x2400 + c.charCodeAt(0))).replace(/\u007f/g, '\u2421')
  .replace(/[\u0080-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, (c) => `[U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`);

// What the copy would hold, for the preview and for writing. encoding: 'auto' (UTF-8 where the bytes are valid
// UTF-8, the guessed legacy encoding elsewhere) or one id of ENCODINGS for every name without the flag.
export function plan(zip, { encoding = 'auto', dropJunk = true } = {}) {
  const legacy = guessLegacy(zip.entries);
  // A ZIP whose old names are mostly not UTF-8 was written in that code page, and a short name in it can be valid
  // UTF-8 by chance (크 in CP949 is C5 A9, which is UTF-8 for ũ): then every unmarked name is read the legacy way,
  // when that encoding reads it. When most unmarked non-ASCII names are valid UTF-8 (a Mac ZIP), each one stays UTF-8.
  const unmarked = zip.entries.filter((e) => !(e.flags & 0x800) && !e.unicodePath && !ascii(e.raw));
  const cut = cutNames(zip.entries);
  const utf8Like = unmarked.filter((e) => validUtf8(e.raw) || cut.has(e)).length, oldLike = oldNames(zip.entries).length; // (names with 3-byte UTF-8 characters stay UTF-8: strongUtf8)
  const legacyFirst = !!legacy && oldLike > utf8Like;
  const rows = [], seen = new Map();
  const out = { rows, legacy, legacyFirst, encoding, undecodable: [], unsafe: [], junk: 0, renamed: 0, mergedDirs: 0, changed: 0, kept: 0, tooLong: [], control: [], c1: [] };
  for (const e of zip.entries) {
    const flagged = !!(e.flags & 0x800), row0 = {};
    let name, read;
    if (flagged && validUtf8(e.raw)) { name = decodeAs(e.raw, 'utf-8'); read = 'flag'; }
    else if (e.unicodePath) { name = e.unicodePath; read = 'unicode-path'; }
    else if (ascii(e.raw)) { name = decodeAs(e.raw, 'utf-8'); read = 'ascii'; }
    else if (encoding === 'auto' && cut.has(e)) { name = decodeAs(e.raw.subarray(0, cutUtf8(e.raw)), 'utf-8'); read = 'utf-8'; row0.guessed = true; row0.cut = e.raw.length - cutUtf8(e.raw); if (flagged) row0.falseFlag = true; }
    else {
      const enc = encoding !== 'auto' ? encoding : !validUtf8(e.raw) ? legacy || 'cp437' : legacyFirst && !strongUtf8(e.raw) && decodeAs(e.raw, legacy) !== null ? legacy : 'utf-8';
      name = decodeAs(e.raw, enc); read = enc;
      row0.guessed = encoding === 'auto';
      if (flagged) row0.falseFlag = true;
    }
    const row = Object.assign(row0, { e, before: flagged || ascii(e.raw) ? decodeAs(e.raw, 'utf-8') ?? decodeAs(e.raw, 'cp437') : decodeAs(e.raw, 'cp437'), read, after: null, why: [], drop: false });
    rows.push(row);
    if (name === null) { out.undecodable.push(row); row.why.push('undecodable'); continue; }
    const nfc = name.normalize('NFC');
    if (nfc !== name) row.why.push('nfc');
    if (read !== 'flag' && read !== 'ascii') row.why.push(read === 'unicode-path' ? 'unicode-path' : row.cut ? 'cut' : 'encoding');
    if (unsafeName(nfc)) { out.unsafe.push(row); row.why.push('unsafe'); }
    if (dropJunk && JUNK(nfc)) { row.drop = true; row.after = nfc; row.why.push('junk'); out.junk++; continue; }
    let final = nfc;
    if (seen.has(final)) {
      if (isDir(e, final)) { row.drop = true; row.after = final; row.why.push('same-folder'); out.mergedDirs++; continue; }
      let k = 2; while (seen.has(withNumber(nfc, k))) k++;
      final = withNumber(nfc, k); row.why.push('renamed'); out.renamed++;
    }
    seen.set(final, row);
    row.after = final;
    row.newRaw = new TextEncoder().encode(final);
    if (row.newRaw.length > 0xffff) out.tooLong.push(row);
    if (CONTROL.test(final)) out.control.push(row);
    if (hasC1(final)) { row.c1 = true; out.c1.push(row); }
    row.setFlag = !ascii(row.newRaw);
    row.nameChanged = !equal(row.newRaw, e.raw) || (row.setFlag && !flagged);
  }
  // a name made by adding a number can still meet a later original name: rows are taken in order, and seen holds
  // every name given out, so a later "a (2).txt" is itself numbered
  for (const r of rows) { if (r.drop || r.nameChanged) out.changed++; if (!r.drop) out.kept++; }
  out.nothing = out.changed === 0 && !out.undecodable.length;
  return out;
}
const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// ---------- writing ----------
// parts: Uint8Array (new header bytes) or [start, end] (a range of the original file, copied as it is)
export function build(zip, p) {
  if (p.undecodable.length) throw new ZipError('undecodable', { n: p.undecodable.length });
  if (p.unsafe.length) throw new ZipError('unsafe', { names: p.unsafe.map((r) => r.after ?? r.before) });
  if (p.nothing) throw new ZipError('nothing');
  if (!p.kept) throw new ZipError('nothing-left');
  if (p.tooLong.length) throw new ZipError('unsupported', { why: 'a name longer than 65,535 bytes in UTF-8, which a ZIP header cannot hold' });
  const byEntry = new Map(p.rows.map((r) => [r.e, r]));
  const parts = [], newOffset = new Map();
  let pos = 0;
  const add = (x) => { parts.push(x); pos += Array.isArray(x) ? x[1] - x[0] : x.length; };
  if (zip.prefix) add([0, zip.prefix]);
  const enc = new TextEncoder();
  const fields = (raw, list, drop) => {
    if (!list || !drop) return raw; // fields that do not split cleanly are kept byte for byte
    const keep = list.filter((x) => x.id !== 0x7075 && !(x.id === 0x6375 && drop === 'comment'));
    const out = new Uint8Array(keep.reduce((n, x) => n + x.raw.length, 0)); let o = 0;
    for (const x of keep) { out.set(x.raw, o); o += x.raw.length; }
    return out;
  };
  for (const e of zip.order) {
    const r = byEntry.get(e);
    if (r.drop) continue;
    newOffset.set(e, pos);
    const lf = e.localFixed.slice();
    const lx = r.nameChanged ? fields(e.localExtra, splitExtra(e.localExtra), true) : e.localExtra;
    if (r.setFlag) put16(lf, 6, u16(lf, 6) | 0x800);
    put16(lf, 26, r.newRaw.length); put16(lf, 28, lx.length);
    const h = new Uint8Array(30 + r.newRaw.length + lx.length);
    h.set(lf, 0); h.set(r.newRaw, 30); h.set(lx, 30 + r.newRaw.length);
    add(h);
    add([e.dataStart, e.spanEnd]);
  }
  const cdStart = pos;
  let count = 0;
  for (const e of zip.entries) {
    const r = byEntry.get(e);
    if (r.drop) continue;
    count++;
    const f = e.fixed.slice();
    let comment = e.comment, drop = r.nameChanged;
    if (r.setFlag && !(e.flags & 0x800) && !ascii(comment)) {
      const c = decodeAs(comment, ENCODINGS.includes(r.read) ? r.read : p.legacy || 'cp437');
      if (c === null) throw new ZipError('unsupported', { why: 'an entry comment that cannot be read in the chosen encoding' });
      comment = enc.encode(c.normalize('NFC')); drop = 'comment';
      if (comment.length > 0xffff) throw new ZipError('unsupported', { why: 'an entry comment longer than 65,535 bytes in UTF-8' });
    }
    let cx = fields(e.cdExtra, e.cdFields, drop);
    const off = newOffset.get(e);
    if (e.z64 && 'offset' in e.z64) {
      cx = cx.slice(); const list = splitExtra(cx), z = list.find((x) => x.id === 1);
      put64(cx, z.raw.byteOffset - cx.byteOffset + 4 + e.z64.offset, off);
    } else if (off >= 0xffffffff) throw new ZipError('unsupported', { why: 'the copy would need ZIP64 fields that the original does not have' });
    else put32(f, 42, off);
    if (r.setFlag) put16(f, 8, u16(f, 8) | 0x800);
    put16(f, 28, r.newRaw.length); put16(f, 30, cx.length); put16(f, 32, comment.length);
    const h = new Uint8Array(46 + r.newRaw.length + cx.length + comment.length);
    h.set(f, 0); h.set(r.newRaw, 46); h.set(cx, 46 + r.newRaw.length); h.set(comment, 46 + r.newRaw.length + cx.length);
    add(h);
  }
  const cdSize = pos - cdStart;
  const old = zip.eocd.raw;
  if (zip.z64) {
    const z = new Uint8Array(56); put32(z, 0, SIG_END64); put64(z, 4, 44); put16(z, 12, zip.z64.madeBy); put16(z, 14, zip.z64.needed);
    put64(z, 24, count); put64(z, 32, count); put64(z, 40, cdSize); put64(z, 48, cdStart);
    const zAt = pos; add(z);
    const l = new Uint8Array(20); put32(l, 0, SIG_LOC64); put64(l, 8, zAt); put32(l, 16, 1); add(l);
  } else if (count >= 0xffff || cdSize >= 0xffffffff || cdStart >= 0xffffffff) throw new ZipError('unsupported', { why: 'the copy would need a ZIP64 end record that the original does not have' });
  const end = new Uint8Array(22 + zip.eocd.comment.length);
  end.set(old.subarray(0, 22), 0);
  const cap = (v, was, max) => (was === max || v >= max ? max : v);
  put16(end, 8, cap(count, u16(old, 8), 0xffff)); put16(end, 10, cap(count, u16(old, 10), 0xffff));
  put32(end, 12, cap(cdSize, u32(old, 12), 0xffffffff)); put32(end, 16, cap(cdStart, u32(old, 16), 0xffffffff));
  end.set(zip.eocd.comment, 22);
  add(end);
  return { parts, size: pos, count };
}

// The copy, read back with the same reader: the names are the planned ones with bit 11 on non-ASCII names, and every
// entry keeps its CRC-32, sizes, method and flags other than bit 11; returns a list of problems (empty when all is well)
export async function verify(zip, p, src) {
  const back = await readZip(src);
  const kept = p.rows.filter((r) => !r.drop);
  const bad = [];
  if (back.entries.length !== kept.length) bad.push(`entries ${back.entries.length} instead of ${kept.length}`);
  for (let i = 0; i < Math.min(kept.length, back.entries.length); i++) {
    const a = kept[i].e, b = back.entries[i], want = kept[i].after;
    const got = b.flags & 0x800 ? decodeAs(b.raw, 'utf-8') : ascii(b.raw) ? decodeAs(b.raw, 'utf-8') : null;
    if (got !== want) bad.push(`name ${i}`);
    if (a.crc !== b.crc || a.csize !== b.csize || a.usize !== b.usize || a.method !== b.method || (a.flags | 0x800) !== (b.flags | 0x800)) bad.push(`header ${i}`);
    if (b.dataStart - b.localOffset !== 30 + b.raw.length + b.localExtra.length || b.spanEnd - b.dataStart !== a.spanEnd - a.dataStart) bad.push(`data ${i}`);
  }
  return bad;
}
