// VCF to Excel: reads contact files in the vCard format (versions 2.1, 3.0 and 4.0) and lays the contacts out as
// rows, one contact per row, for an Excel workbook (written by Fix CSV for Excel's engine, src/csv-excel.js, with
// every cell as text) or a UTF-8 CSV file with a byte order mark.
// Written from the format descriptions only: vCard 2.1 (versit Consortium, September 18, 1996), RFC 2425 and
// RFC 2426 (vCard 3.0), RFC 6350 (vCard 4.0), and RFC 2045 for quoted-printable. No outside vCard library.
// No DOM here: the page (src/tools/vcf-to-excel.js) and the Node tests (tests/vcard.mjs) both use it.
//
// How a file is read, in three steps:
// 1. scan(): the bytes are split into physical lines (CRLF, LF, CR, and the CR CR LF some phones write), and the
//    lines into properties: a line that starts with a space or tab continues the one before it (RFC 6350 3.2: the
//    line break and that one white-space character are removed); a quoted-printable value whose line ends with "="
//    goes on with the next line as it is (RFC 2045 soft line break); a BASE64 value (vCard 2.1) goes on while lines
//    hold only base64 letters, until a blank line or a line with a colon. Lines are joined as bytes, so a letter cut
//    in two by a fold is whole again before it is decoded. BEGIN:VCARD and END:VCARD mark the cards; a card inside a
//    card (vCard 2.1 AGENT) is counted and left out. Binary values (photos, sounds, keys) are measured, not kept.
// 2. The text encoding: a CHARSET parameter decides for its own value; text without one is read in one encoding for
//    the whole file, which Automatic guesses with Fix CSV for Excel's rules (src/csv-excel.js detect) from the bytes
//    that need it (the values outside ASCII, quoted-printable ones after decoding); a file in UTF-16 is turned into
//    UTF-8 first.
// 3. Each value is decoded, unescaped (3.0 and 4.0: \n or \N is a line break, \, \; \\ and a backslash before another
//    ASCII sign give the sign; 2.1: only \;) and, for the compound properties N, ADR and ORG, split at the semicolons that are not
//    escaped. Commas are kept as written: the parts of a value are not split at commas.

import { detect, CsvError, convert, formulaLike } from './csv-excel.js';

export class VcfError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}

export const MAX_BYTES = 1 << 30; // 1 GiB: larger files are refused before they are read
// fields (property lines with their folded lines) kept from one file; at the next one the file is refused (VcfError
// 'many'). What it guards: each field costs memory of its own besides its bytes (its place, its row cells), so a file
// of many short fields is stopped here. The lines of one field (folded, or quoted-printable soft line breaks) are not
// counted: they are joined into one buffer, so their memory follows the bytes of the value (a NOTE over 5,000,000
// lines, 20 MB: 85 and 96 MiB at most for the whole work, folded and quoted-printable). Measured in Node.js 24 on
// 2026-12-09 (research/vcf-to-excel/memory.csv): 1,100,000 fields (100,000 contacts) took 982 MiB at most for the whole page's
// work (read, table, .xlsx)
export const MAX_FIELDS = 2000000;
const CHUNK = 4 << 20; // bytes read at a time
const SAMPLE_CAP = 4 << 20; // bytes collected to guess the encoding of text without a CHARSET

// Node's ICU decoder for euc-kr does not know the CP949 extension that browsers decode, so the Node tests put in
// their own decoders; the page uses the browser's.
let makeDecoder = (label, fatal) => new TextDecoder(label, { fatal });
export const setDecoderFactory = (f) => { makeDecoder = f; decoders.clear(); };

const readBytes = async (blob, from, to) => new Uint8Array(await blob.slice(from, Math.min(to, blob.size)).arrayBuffer());
const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
// The bytes the cards keep are copied into shared blocks of BLOCK bytes: a property's head and then its value, one
// after the other, and the property holds only where they are (block, h, m, e: the head is h to m, the value m to e,
// e -1 for a binary value that is measured, not kept). A copy of its own for each head and value (slice()) gave every
// property two buffers and two views: 260 MiB at most for a 3,000,000-byte file of short lines (2026-12-09). A
// property longer than a quarter of a block gets a buffer of its own; the rest of a block that a property does not
// fit in is left unused.
const BLOCK = 1 << 16;
const EMPTY = new Uint8Array(0);
function store() {
  let block = new Uint8Array(0), used = 0;
  // put(parts, len): the parts one after another; returns [buffer, start]
  return (parts, len) => {
    let to, at;
    if (len > BLOCK >> 2) { to = new Uint8Array(len); at = 0; } else {
      if (used + len > block.length) { block = new Uint8Array(BLOCK); used = 0; }
      to = block; at = used; used += len;
    }
    let o = at; for (const p of parts) { to.set(p, o); o += p.length; }
    return [to, at];
  };
}
export const headOf = (p) => p.block.subarray(p.h, p.m);
export const valueOf = (p) => (p.e < 0 ? null : p.block.subarray(p.m, p.e));

// ---------- step 1: lines and properties ----------
// The head of a property line is everything before the first colon that is not inside double quotes:
// [group "."] name *(";" param). Only ASCII matters for finding it, so it is read byte by byte.
function headEnd(b) {
  let q = false;
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c === 0x22) q = !q;
    else if (c === 0x3a && !q) return i;
  }
  return -1;
}
// Splits a head (as text) into group, name and parameters. Parameters: name=value (values split at commas outside
// quotes, quotes removed) or a bare word, as vCard 2.1 writes types (TEL;HOME;FAX) and encodings (;QUOTED-PRINTABLE).
export function parseHead(h) {
  const parts = []; let cur = '', q = false;
  for (let i = 0; i < h.length; i++) {
    const c = h[i];
    if (c === '"') { q = !q; cur += c; } else if (c === ';' && !q) { parts.push(cur); cur = ''; } else if (c === '\\' && !q && h[i + 1] === ';') { cur += ';'; i++; } else cur += c;
  }
  parts.push(cur);
  const full = parts.shift().trim();
  const dot = full.lastIndexOf('.');
  const group = dot > 0 ? full.slice(0, dot) : '', name = (dot > 0 ? full.slice(dot + 1) : full).toUpperCase();
  const params = []; // [NAME, [values]]; a bare word has the name '' and itself as the value
  for (const p of parts) {
    const t = p.trim(); if (!t) continue;
    const eq = t.indexOf('=');
    if (eq < 0) { params.push(['', [t]]); continue; }
    const pn = t.slice(0, eq).trim().toUpperCase(), raw = t.slice(eq + 1).trim();
    const vals = []; let v = '', qq = false;
    for (const c of raw) { if (c === '"') qq = !qq; else if (c === ',' && !qq) { vals.push(v); v = ''; } else v += c; }
    vals.push(v);
    params.push([pn, vals.map((x) => x.trim())]);
  }
  return { group, name, params };
}
const ENCODING_WORDS = new Set(['QUOTED-PRINTABLE', 'BASE64', 'B', '8BIT', '7BIT']);
const paramValues = (params, name) => params.filter(([n]) => n === name).flatMap(([, v]) => v);
function encodingOf(params) {
  const e = [...paramValues(params, 'ENCODING'), ...paramValues(params, '').filter((x) => ENCODING_WORDS.has(x.toUpperCase()))].map((x) => x.toUpperCase());
  if (e.includes('QUOTED-PRINTABLE')) return 'qp';
  if (e.includes('BASE64') || e.includes('B')) return 'b64';
  return '';
}
const BINARY_NAMES = new Set(['PHOTO', 'LOGO', 'SOUND', 'KEY']);
const B64_LINE = /^[\sA-Za-z0-9+/=]*$/;

// Reads the file's bytes into cards. Each property keeps the bytes of its head and of its value (quoted-printable
// lines joined, not yet decoded); binary values keep only their length. onProgress(done, total) after each slice.
export async function scan(blob, { onProgress, maxFields = MAX_FIELDS } = {}) {
  const cards = []; let fields = 0;
  const stats = { lines: 0, outside: 0, outsideAt: [], noColon: 0, noColonAt: [], nested: 0, unclosed: 0, endWithout: 0 };
  let card = null, depth = 0; // depth > 0: inside a card inside this card (vCard 2.1 AGENT), left out
  let prop = null; // { line, head, buf, len, enc, binary, binLen, qpOpen }
  const put = store();
  const finish = () => {
    if (!prop) return;
    const p = prop; prop = null;
    if (depth > 0 || !card) return;
    if (++fields > maxFields) throw new VcfError('many', { limit: maxFields });
    const hl = p.head.length, [block, h] = p.binary ? put([p.head], hl) : put([p.head, p.buf.subarray(0, p.len)], hl + p.len);
    card.props.push({ line: p.line, block, h, m: h + hl, e: p.binary ? -1 : h + hl + p.len, binLen: p.binLen, enc: p.enc, binary: p.binary });
  };
  // the value's bytes into one buffer of its own that grows by doubling (copied into the blocks at finish()): a value
  // folded over millions of lines kept a view for each line before, about 190 bytes of memory for a line of 4 bytes
  // (963 MiB for 5,000,000 folds, 2026-12-09); now the memory is at most about twice the value's bytes
  const add = (u) => {
    if (prop.binary) { prop.binLen += u.length; return; }
    const need = prop.len + u.length;
    if (need > prop.buf.length) { const b = new Uint8Array(Math.max(need, prop.buf.length * 2, 64)); b.set(prop.buf.subarray(0, prop.len)); prop.buf = b; }
    prop.buf.set(u, prop.len); prop.len = need;
  };
  // a line of a quoted-printable value: a "=" at its end is a soft line break, so the value goes on with the next line
  const addQp = (u) => { const open = u.length > 0 && u[u.length - 1] === 0x3d; add(open ? u.subarray(0, u.length - 1) : u); prop.qpOpen = open; };
  const isMark = (b) => b.length < 40 && /^\s*(BEGIN|END)\s*:\s*VCARD\s*$/i.test(latin1(b)); // the length first: no string for each long line
  const physical = (b, lineNo) => {
    if (prop) { // does this line go on with the property being read?
      if (prop.qpOpen && !isMark(b)) { addQp(b); return; }
      if (b.length && (b[0] === 0x20 || b[0] === 0x09)) { const rest = b.subarray(1); if (prop.enc === 'qp') addQp(rest); else add(rest); return; } // folded line
      if (prop.enc === 'b64' && b.length && headEnd(b) < 0 && B64_LINE.test(latin1(b))) { add(b); return; } // vCard 2.1 base64 lines without indent
      finish();
    }
    if (!b.length) return; // blank line
    const at = headEnd(b);
    if (isMark(b)) {
      if (/^\s*BEGIN/i.test(latin1(b.subarray(0, 8)))) {
        if (card) { depth++; if (depth === 1) stats.nested++; return; }
        card = { line: lineNo, props: [] }; depth = 0; return;
      }
      if (!card) { stats.endWithout++; return; }
      if (depth > 0) { depth--; return; }
      cards.push(card); card = null; return;
    }
    if (!card) { stats.outside++; if (stats.outsideAt.length < 5) stats.outsideAt.push(lineNo); return; }
    if (at < 0) { if (depth === 0) { stats.noColon++; if (stats.noColonAt.length < 5) stats.noColonAt.push(lineNo); } return; }
    const head = b.subarray(0, at), value = b.subarray(at + 1);
    const { name, params } = parseHead(latin1(head));
    const enc = encodingOf(params);
    const binary = enc === 'b64' || (BINARY_NAMES.has(name) && /^data:/i.test(latin1(value.subarray(0, 5))));
    prop = { line: lineNo, head, buf: EMPTY, len: 0, enc, binary, binLen: 0, qpOpen: false };
    if (enc === 'qp') addQp(value); else add(value);
  };
  // physical lines: CR LF, LF, CR, and CR CR LF (one break)
  let carry = new Uint8Array(0), lineNo = 0, pendingCR = false;
  const total = Math.max(1, Math.ceil(blob.size / CHUNK));
  for (let i = 0, off = 0; off < blob.size; i++, off += CHUNK) {
    let b = await readBytes(blob, off, off + CHUNK);
    if (carry.length) { const u = new Uint8Array(carry.length + b.length); u.set(carry); u.set(b, carry.length); b = u; }
    let start = 0;
    for (let j = 0; j < b.length; j++) {
      const c = b[j];
      if (pendingCR) { // the last slice ended in CR: a CR or LF right after it belongs to the same break
        if (j === start && (c === 0x0d || c === 0x0a)) { start = j + 1; if (c === 0x0a) pendingCR = false; continue; }
        pendingCR = false;
      }
      if (c !== 0x0a && c !== 0x0d) continue;
      physical(b.subarray(start, j), ++lineNo);
      if (c === 0x0d) { let k = j + 1; while (k < b.length && b[k] === 0x0d) k++; if (k >= b.length) { j = k - 1; pendingCR = true; } else j = b[k] === 0x0a ? k : k - 1; }
      start = j + 1;
    }
    carry = b.slice(start);
    if (onProgress) await onProgress(i + 1, total);
  }
  if (carry.length) physical(carry, ++lineNo);
  finish();
  if (card) { stats.unclosed++; cards.push(card); }
  stats.lines = lineNo;
  return { cards, stats };
}

// ---------- step 2: encodings ----------
// quoted-printable (RFC 2045): =XX is a byte; anything else is kept as it is
export function qpDecode(b) {
  const out = new Uint8Array(b.length); let n = 0;
  const hex = (c) => (c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 55 : c >= 0x61 && c <= 0x66 ? c - 87 : -1);
  for (let i = 0; i < b.length; i++) {
    if (b[i] === 0x3d && i + 2 < b.length + 0 && hex(b[i + 1]) >= 0 && hex(b[i + 2]) >= 0) { out[n++] = hex(b[i + 1]) * 16 + hex(b[i + 2]); i += 2; } else out[n++] = b[i];
  }
  return out.subarray(0, n);
}
const nonAscii = (b) => { for (let i = 0; i < b.length; i++) if (b[i] > 0x7f) return true; return false; };
const decoders = new Map();
// a decoder for a CHARSET value, or null when the browser does not know it
function decoderFor(label) {
  const k = String(label).trim().toLowerCase();
  if (decoders.has(k)) return decoders.get(k);
  let d = null; try { d = makeDecoder(k, false); } catch { d = null; }
  decoders.set(k, d);
  return d;
}
export const resetDecoders = () => decoders.clear();
// the bytes of a value as stored (quoted-printable decoded), and its CHARSET
function rawValue(p, params) {
  const charset = paramValues(params, 'CHARSET')[0] || null;
  return { bytes: p.enc === 'qp' ? qpDecode(p.value) : p.value, charset }; // (p: a property of readContacts, with head and value)
}

// The encoding for text without a CHARSET: Fix CSV for Excel's guess (BOM, UTF-16 by zeros, ASCII, valid UTF-8,
// then CP949 or Shift_JIS) on the bytes that need it.
const NL = new Uint8Array([10]); // one line end between the pieces, the same for all (a buffer each held 100,000s)
export async function guessEncoding(scanned) {
  const parts = []; let len = 0;
  all: for (const c of scanned.cards) for (const p of c.props) {
    if (p.binary) continue;
    // the head is parsed only for a value that has bytes outside ASCII (its CHARSET decides whether they count)
    const head = headOf(p), value = valueOf(p);
    const bytes = p.enc === 'qp' ? qpDecode(value) : value, high = nonAscii(bytes);
    const charset = high ? paramValues(parseHead(latin1(head)).params, 'CHARSET')[0] || null : null;
    if (nonAscii(head)) { parts.push(head, NL); len += head.length + 1; }
    if (high && !charset) { parts.push(bytes, NL); len += bytes.length + 1; }
    if (len > SAMPLE_CAP) break all;
  }
  if (!len) return { encoding: 'utf-8', how: 'ascii' };
  // Western European text without a CHARSET (Windows-1252, as older Outlook and phone exports write it): single accented
  // letters inside words of ASCII letters. Korean and Japanese text has its high bytes in runs of two or more, and
  // Shift_JIS would read a lone 0xDC as a half-width katakana without any unreadable character to warn about.
  if (looksWestern(parts)) return { encoding: 'windows-1252', how: 'western' };
  // one buffer for the Blob: a Blob of 100,000s of small parts held memory for each part
  const one = new Uint8Array(len); let o = 0; for (const b of parts) { one.set(b, o); o += b.length; }
  try { const d = await detect(new Blob([one])); return { encoding: d.encoding, how: d.how, doubt: d.doubt || null }; } catch { return { encoding: 'utf-8', how: 'unreadable' }; }
}

// true when the bytes are not valid UTF-8 and at least 9 in 10 of their high bytes are a lone Latin-1 letter (0xC0-0xFF)
// next to an ASCII letter, with no run of two high bytes in more than 1 in 10 (the shape of Müller, José, Ünal)
export function looksWestern(parts) {
  let n = 0, lone = 0, pairs = 0; const bufs = parts.filter((b) => b.length > 1 || b[0] !== 10);
  const utf8 = new TextDecoder('utf-8', { fatal: true }); // one decoder for all (each call without stream starts afresh)
  try { for (const b of bufs) utf8.decode(b); return false; } catch { /* not UTF-8: go on */ }
  const letter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  for (const b of bufs) for (let i = 0; i < b.length; i++) {
    if (b[i] < 0x80) continue;
    n++;
    const hiPrev = i > 0 && b[i - 1] >= 0x80, hiNext = i + 1 < b.length && b[i + 1] >= 0x80;
    if (hiPrev || hiNext) { pairs++; continue; }
    if (b[i] >= 0xC0 && ((i > 0 && letter(b[i - 1])) || (i + 1 < b.length && letter(b[i + 1])))) lone++;
  }
  return n > 0 && lone * 10 >= n * 9 && pairs * 10 <= n;
}

// ---------- step 3: values ----------
// 3.0 and 4.0: \n \N line break, a backslash before an ASCII sign (\, \; \\ \: \") gives the sign, before other
// letters it is kept; 2.1: \; only (its grammar escapes nothing else). Splitting at unescaped semicolons for compound values.
// The text between escapes is taken as slices, not a letter at a time: adding one letter at a time made a piece of
// memory for each letter (a note of 5,000,000 letters: about 270 MiB more, 2026-12-09).
function unescapeParts(s, version, compound) {
  const out = []; let pieces = [], from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 92 && i + 1 < s.length) { // a backslash
      const d = s[i + 1];
      if (version !== '2.1' && (d === 'n' || d === 'N')) { pieces.push(s.slice(from, i), '\n'); from = ++i + 1; continue; }
      // 3.0 and 4.0: \, \; \\ (RFC 6350 3.4), and any other ASCII sign after a backslash (Gmail writes \" and \:)
      if (d === ';' || (version !== '2.1' && /[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/.test(d))) { pieces.push(s.slice(from, i), d); from = ++i + 1; continue; }
      continue; // kept, with the letter after it read as usual
    }
    if (c === 59 && compound) { pieces.push(s.slice(from, i)); out.push(pieces.join('')); pieces = []; from = i + 1; }
  }
  pieces.push(s.slice(from));
  out.push(pieces.join(''));
  return out.map((x) => x.replace(/\r\n?/g, '\n'));
}
const COMPOUND = new Set(['N', 'ADR', 'ORG']);
const FILE_ONLY = new Set(['VERSION', 'PRODID', 'REV', 'UID', 'X-ABUID']); // about the file, not the person: left out quietly
const KNOWN = new Set(['FN', 'N', 'NICKNAME', 'ORG', 'TITLE', 'TEL', 'EMAIL', 'ADR', 'BDAY', 'ANNIVERSARY', 'X-ANNIVERSARY', 'NOTE', 'URL', 'CATEGORIES', 'PHOTO', 'X-ABLABEL']);
const DROP_TYPES = new Set(['voice', 'internet', 'pref', 'x400']);
// Apple writes standard labels as _$!<HomePage>!$_
const cleanLabel = (s) => { const m = /^_\$!<(.*)>!\$_$/.exec(s.trim()); return (m ? m[1] : s).trim(); };
const lowerAscii = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

// Turns the scanned cards into contacts. encoding: for text without a CHARSET (a TextDecoder label).
// Returns { contacts, notes } where notes counts what was not put into a column.
export function readContacts(scanned, encoding) {
  const fallback = decoderFor(encoding) || decoderFor('utf-8');
  const unknownCharsets = new Map();
  const notes = { photos: 0, binary: 0, other: new Map(), otherContacts: 0, unreadable: 0, unreadableValues: 0, versions: {}, noVersion: 0, empty: 0, emptyAt: [], charsets: new Map() };
  const contacts = [];
  scanned.cards.forEach((card, ci) => {
    const props = card.props.map((p) => { const head = headOf(p), h = parseHead(fallback.decode(head)); return { ...p, head, value: valueOf(p), ...h }; });
    const vp = props.find((p) => p.name === 'VERSION' && p.value), ver = vp ? fallback.decode(vp.value).trim() : '';
    if (!ver) notes.noVersion++;
    const v = ver === '3.0' || ver === '4.0' ? ver : '2.1'; // no VERSION line, or another one: read by the 2.1 rules
    notes.versions[ver || 'none'] = (notes.versions[ver || 'none'] || 0) + 1;
    const labels = new Map();
    const text = (p) => {
      const { bytes, charset } = rawValue(p, p.params);
      let d = fallback;
      if (charset) { const cd = decoderFor(charset); if (cd) { d = cd; notes.charsets.set(charset.toUpperCase(), (notes.charsets.get(charset.toUpperCase()) || 0) + 1); } else unknownCharsets.set(charset, (unknownCharsets.get(charset) || 0) + 1); }
      const s = d.decode(bytes);
      const bad = (s.match(/�/g) || []).length;
      if (bad) { notes.unreadable += bad; notes.unreadableValues++; }
      return s;
    };
    for (const p of props) if (p.name === 'X-ABLABEL' && p.group && p.value) labels.set(p.group.toUpperCase(), cleanLabel(unescapeParts(text(p), v, false)[0]));
    const c = { card: ci + 1, line: card.line, version: v, fn: '', n: ['', '', '', '', ''], nickname: [], org: [], title: [], tel: [], email: [], adr: [], bday: '', anniversary: '', note: [], url: [], categories: [], photo: false, other: [] };
    const typeOf = (p) => {
      const types = [...paramValues(p.params, 'TYPE'), ...paramValues(p.params, '').filter((x) => !ENCODING_WORDS.has(x.toUpperCase()))].flatMap((x) => x.split(',')).map((x) => lowerAscii(x.trim())).filter(Boolean);
      const pref = types.includes('pref') || paramValues(p.params, 'PREF').length > 0;
      const label = p.group ? labels.get(p.group.toUpperCase()) : null;
      const shown = label ? [label] : [...new Set(types.filter((x) => !DROP_TYPES.has(x)))];
      return { types, label: [...shown, ...(pref ? ['preferred'] : [])].join(', ') };
    };
    for (const p of props) {
      if (p.name === 'PHOTO') { c.photo = true; continue; }
      if (p.binary) { notes.binary++; c.other.push({ name: p.name, label: '', value: null }); continue; }
      if (FILE_ONLY.has(p.name) || p.name === 'X-ABLABEL') { if (p.name === 'X-ABLABEL' && (!p.group || !props.some((q) => q !== p && q.group && q.group.toUpperCase() === p.group.toUpperCase()))) c.other.push({ name: p.name, label: '', value: unescapeParts(text(p), v, false)[0] }); continue; }
      const raw = text(p);
      const parts = unescapeParts(raw, v, COMPOUND.has(p.name));
      const one = parts[0];
      switch (p.name) {
        case 'FN': if (!c.fn) c.fn = one; else c.other.push({ name: 'FN', label: '', value: one }); break;
        case 'N': if (c.n.every((x) => !x)) c.n = [0, 1, 2, 3, 4].map((i) => parts[i] || ''); else c.other.push({ name: 'N', label: '', value: parts.join(' ') }); break;
        case 'NICKNAME': if (one) c.nickname.push(one); break;
        case 'ORG': if (parts.some(Boolean)) c.org.push(parts); break;
        case 'TITLE': if (one) c.title.push(one); break;
        case 'TEL': case 'EMAIL': case 'URL': {
          let val = one;
          if (p.name === 'TEL' && /^tel:/i.test(val) && paramValues(p.params, 'VALUE').some((x) => /^uri$/i.test(x))) val = val.slice(4); // 4.0 tel: URI
          if (!val.trim()) break;
          c[p.name.toLowerCase()].push({ value: val, type: typeOf(p).label, types: typeOf(p).types });
          break;
        }
        case 'ADR': if (parts.some((x) => x.trim())) c.adr.push({ parts: [0, 1, 2, 3, 4, 5, 6].map((i) => parts[i] || ''), type: typeOf(p).label, types: typeOf(p).types }); break;
        case 'BDAY': if (!c.bday) c.bday = one; break;
        case 'ANNIVERSARY': case 'X-ANNIVERSARY': if (!c.anniversary) c.anniversary = one; break;
        case 'NOTE': if (one) c.note.push(one); break;
        case 'CATEGORIES': if (one) c.categories.push(one); break;
        default: if (parts.join('') !== '') c.other.push({ name: p.name, label: typeOf(p).label, value: parts.join(';') });
      }
    }
    if (c.photo) notes.photos++;
    for (const o of c.other) notes.other.set(o.name, (notes.other.get(o.name) || 0) + 1);
    if (c.other.length) notes.otherContacts++;
    contacts.push(c);
  });
  notes.unknownCharsets = unknownCharsets;
  return { contacts, notes };
}
// true when a contact has nothing for the columns (with or without the Other column)
export const isEmpty = (c, other) => !c.fn && c.n.every((x) => !x) && !c.nickname.length && !c.org.length && !c.title.length && !c.tel.length && !c.email.length && !c.adr.length && !c.bday && !c.anniversary && !c.note.length && !c.url.length && !c.categories.length && !(other && c.other.length);

// A date written as 8 digits (vCard 2.1 and 4.0 basic form, 19800101) is shown as 1980-01-01; anything else as written.
export const showDate = (s) => (/^\d{8}$/.test(s.trim()) ? `${s.trim().slice(0, 4)}-${s.trim().slice(4, 6)}-${s.trim().slice(6)}` : s);
const join = (a, sep) => a.filter((x) => x !== '').join(sep);
const otherLine = (o) => `${o.name}${o.label ? ` (${o.label})` : ''}: ${o.value === null ? '[binary data, not exported]' : o.value}`;

// ---------- the table ----------
// Standard columns: names, organization and title, then numbered columns for phones, emails, addresses and web
// addresses (as many as the contact with the most has, at least one of each), then dates, categories, note, and
// with `other` one column for the fields that have no column of their own.
export function standardTable(contacts, { other = false } = {}) {
  const max = (k) => Math.max(1, ...contacts.map((c) => c[k].length));
  const nt = max('tel'), ne = max('email'), na = max('adr'), nu = max('url');
  const header = ['Full name', 'First name', 'Middle name', 'Last name', 'Prefix', 'Suffix', 'Nickname', 'Organization', 'Department', 'Title'];
  for (let i = 1; i <= nt; i++) header.push(`Phone ${i}`, `Phone ${i} type`);
  for (let i = 1; i <= ne; i++) header.push(`Email ${i}`, `Email ${i} type`);
  for (let i = 1; i <= na; i++) header.push(`Address ${i} type`, `Address ${i} street`, `Address ${i} city`, `Address ${i} region`, `Address ${i} postal code`, `Address ${i} country`);
  for (let i = 1; i <= nu; i++) header.push(`Web page ${i}`);
  header.push('Birthday', 'Anniversary', 'Categories', 'Note');
  if (other) header.push('Other');
  const rows = contacts.map((c) => {
    const r = [c.fn, c.n[1], c.n[2], c.n[0], c.n[3], c.n[4], join(c.nickname, ', '), join(c.org.map((o) => o[0]), '; '), join(c.org.map((o) => join(o.slice(1), ', ')), '; '), join(c.title, '; ')];
    for (let i = 0; i < nt; i++) r.push(c.tel[i]?.value ?? '', c.tel[i]?.type ?? '');
    for (let i = 0; i < ne; i++) r.push(c.email[i]?.value ?? '', c.email[i]?.type ?? '');
    for (let i = 0; i < na; i++) { const a = c.adr[i]; r.push(a ? a.type : '', a ? join([a.parts[0], a.parts[1], a.parts[2]], ', ') : '', a?.parts[3] ?? '', a?.parts[4] ?? '', a?.parts[5] ?? '', a?.parts[6] ?? ''); }
    for (let i = 0; i < nu; i++) r.push(c.url[i]?.value ?? '');
    r.push(showDate(c.bday), showDate(c.anniversary), join(c.categories, ', '), join(c.note, '\n\n'));
    if (other) r.push(c.other.map(otherLine).join('\n'));
    return r;
  });
  return { header, rows, left: { tel: 0, email: 0, adr: 0, url: 0 } };
}

// Outlook: the column headings of Microsoft's sample file for importing contacts into Outlook (linked from
// "Create or edit .csv files to import into Outlook" on support.microsoft.com, downloaded November 30, 2026), in its
// order. Each phone, email and address goes to the column its TYPE names, in file order; what finds no free column is
// counted (left), not written.
export const OUTLOOK = ['Title', 'First Name', 'Middle Name', 'Last Name', 'Suffix', 'Company', 'Department', 'Job Title', 'Business Street', 'Business Street 2', 'Business Street 3', 'Business City', 'Business State', 'Business Postal Code', 'Business Country/Region', 'Home Street', 'Home Street 2', 'Home Street 3', 'Home City', 'Home State', 'Home Postal Code', 'Home Country/Region', 'Other Street', 'Other Street 2', 'Other Street 3', 'Other City', 'Other State', 'Other Postal Code', 'Other Country/Region', "Assistant's Phone", 'Business Fax', 'Business Phone', 'Business Phone 2', 'Callback', 'Car Phone', 'Company Main Phone', 'Home Fax', 'Home Phone', 'Home Phone 2', 'ISDN', 'Mobile Phone', 'Other Fax', 'Other Phone', 'Pager', 'Primary Phone', 'Radio Phone', 'TTY/TDD Phone', 'Telex', 'Account', 'Anniversary', "Assistant's Name", 'Billing Information', 'Birthday', 'Business Address PO Box', 'Categories', 'Children', 'Directory Server', 'E-mail Address', 'E-mail Type', 'E-mail Display Name', 'E-mail 2 Address', 'E-mail 2 Type', 'E-mail 2 Display Name', 'E-mail 3 Address', 'E-mail 3 Type', 'E-mail 3 Display Name', 'Gender', 'Government ID Number', 'Hobby', 'Home Address PO Box', 'Initials', 'Internet Free Busy', 'Keywords', 'Language', 'Location', "Manager's Name", 'Mileage', 'Notes', 'Office Location', 'Organizational ID Number', 'Other Address PO Box', 'Priority', 'Private', 'Profession', 'Referred By', 'Sensitivity', 'Spouse', 'User 1', 'User 2', 'User 3', 'User 4', 'Web Page'];
// the phone columns a TEL may go to, by its types (first free one wins)
function phoneSlots(types) {
  const t = new Set(types);
  if (t.has('fax')) return t.has('work') ? ['Business Fax', 'Other Fax'] : t.has('home') ? ['Home Fax', 'Other Fax'] : ['Other Fax'];
  if (t.has('cell') || t.has('mobile') || t.has('iphone')) return ['Mobile Phone', 'Other Phone'];
  if (t.has('pager')) return ['Pager', 'Other Phone'];
  if (t.has('car')) return ['Car Phone', 'Other Phone'];
  if (t.has('isdn')) return ['ISDN', 'Other Phone'];
  if (t.has('work')) return ['Business Phone', 'Business Phone 2', 'Other Phone'];
  if (t.has('home')) return ['Home Phone', 'Home Phone 2', 'Other Phone'];
  if (t.has('main')) return ['Company Main Phone', 'Other Phone'];
  return ['Other Phone', 'Primary Phone'];
}
export function outlookTable(contacts) {
  const idx = new Map(OUTLOOK.map((h, i) => [h, i]));
  const left = { tel: 0, email: 0, adr: 0, url: 0 };
  const rows = contacts.map((c) => {
    const r = OUTLOOK.map(() => '');
    const put = (col, val) => { if (val === '' || val == null) return true; const i = idx.get(col); if (r[i] !== '') return false; r[i] = val; return true; };
    put('Title', c.n[3]); put('First Name', c.n[1] || (c.n.every((x) => !x) ? c.fn : '')); put('Middle Name', c.n[2]); put('Last Name', c.n[0]); put('Suffix', c.n[4]);
    put('Company', join(c.org.map((o) => o[0]), '; ')); put('Department', join(c.org.map((o) => join(o.slice(1), ', ')), '; ')); put('Job Title', join(c.title, '; '));
    for (const t of c.tel) if (!phoneSlots(t.types).some((col) => put(col, t.value))) left.tel++;
    c.email.forEach((e, i) => { if (i < 3) put(['E-mail Address', 'E-mail 2 Address', 'E-mail 3 Address'][i], e.value); else left.email++; });
    for (const a of c.adr) {
      const t = new Set(a.types), kinds = t.has('work') ? ['Business', 'Other'] : t.has('home') ? ['Home', 'Other'] : ['Other'];
      const k = kinds.find((x) => r[idx.get(`${x} Street`)] === '' && r[idx.get(`${x} City`)] === '' && r[idx.get(`${x} Postal Code`)] === '' && r[idx.get(`${x} Country/Region`)] === '');
      if (!k) { left.adr++; continue; }
      put(`${k} Street`, a.parts[2]); put(`${k} Street 2`, a.parts[1]); put(`${k} City`, a.parts[3]); put(`${k} State`, a.parts[4]); put(`${k} Postal Code`, a.parts[5]); put(`${k} Country/Region`, a.parts[6]);
      put(k === 'Business' ? 'Business Address PO Box' : k === 'Home' ? 'Home Address PO Box' : 'Other Address PO Box', a.parts[0]);
    }
    c.url.forEach((u, i) => { if (i === 0) put('Web Page', u.value); else left.url++; });
    put('Birthday', showDate(c.bday)); put('Anniversary', showDate(c.anniversary)); put('Categories', join(c.categories, ', ')); put('Notes', join(c.note, '\n\n'));
    return r;
  });
  return { header: OUTLOOK.slice(), rows, left };
}

// ---------- writing ----------
// CSV (RFC 4180): a cell with a comma, a quote or a line break is quoted, quotes doubled; rows end with CRLF.
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export const csvText = (header, rows) => [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
export function csvBlob(header, rows) {
  const enc = new TextEncoder(), parts = [new Uint8Array([0xef, 0xbb, 0xbf])];
  let buf = csvCell(header[0] ?? '') + header.slice(1).map((x) => ',' + csvCell(x)).join('') + '\r\n';
  for (const r of rows) { buf += r.map(csvCell).join(',') + '\r\n'; if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; } }
  parts.push(enc.encode(buf));
  return new Blob(parts, { type: 'text/csv;charset=utf-8' });
}
// cells a spreadsheet may read as a formula when it opens a CSV (Fix CSV for Excel's rule)
export const formulaCells = (rows) => { let n = 0; for (const r of rows) for (const v of r) if (v && formulaLike(v)) n++; return n; };
// .xlsx: the table as UTF-8 CSV text, written by Fix CSV for Excel's converter with every cell as text. A cell over
// Excel's 32,767 characters stops it (CsvError 'cell', with the row of the sheet).
export async function xlsxBlob(header, rows, { fflate, name }) {
  const r = await convert(new Blob([csvText(header, rows)]), { encoding: 'utf-8', delimiter: ',', to: 'xlsx', fflate, name });
  return r.blob;
}

// ---------- the whole file ----------
// What the page calls when a file is chosen: refuses what is not a vCard file, scans it, guesses the encoding.
export async function open(blob, { onProgress, maxFields } = {}) {
  if (!blob.size) throw new VcfError('empty');
  if (blob.size > MAX_BYTES) throw new VcfError('big', { limit: MAX_BYTES });
  let file = blob, found;
  try { found = await detect(blob); } catch (e) { if (e instanceof CsvError) throw new VcfError(e.code === 'empty' ? 'empty' : 'notVcf', { kind: e.code }); throw e; }
  let utf16 = null;
  if (found.encoding === 'utf-16le' || found.encoding === 'utf-16be') { // read as text first, then as UTF-8 bytes
    utf16 = found.encoding;
    const s = makeDecoder(found.encoding, false).decode(await readBytes(blob, 0, blob.size));
    file = new Blob([new TextEncoder().encode(s.replace(/^﻿/, ''))]);
  } else if (found.how === 'bom' && found.encoding === 'utf-8') file = blob.slice(3);
  const scanned = await scan(file, { onProgress, maxFields });
  if (!scanned.cards.length) throw new VcfError('noCards');
  // a UTF-16 file or a UTF-8 BOM decides for the whole file; `shown` is what the page names
  const guess = utf16 || found.how === 'bom' ? { encoding: 'utf-8', how: found.how, shown: utf16 || 'utf-8' } : await guessEncoding(scanned);
  return { scanned, guess, utf16 };
}

// The rows to save: contacts with nothing for the columns are skipped (counted, with their card numbers).
// layout: 'standard' | 'outlook'; other: add the Other column (standard only).
export function tableFor(read, { layout = 'standard', other = false } = {}) {
  const useOther = layout === 'standard' && other;
  const kept = read.contacts.filter((c) => !isEmpty(c, useOther));
  const skipped = read.contacts.filter((c) => isEmpty(c, useOther));
  const t = layout === 'outlook' ? outlookTable(kept) : standardTable(kept, { other: useOther });
  return { ...t, kept, skipped };
}
