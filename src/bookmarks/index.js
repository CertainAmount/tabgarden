// Reader for bookmark files in the Netscape Bookmark File format (bookmarks.html exported by browsers).
// The file is loose HTML (no closing </DT>, <p> after <DL>); it is read here token by token, without an HTML parser,
// so the result is the same in browsers and in Node. Nothing in the file is run or opened: text comes back as text.
import { ENTITIES, LEGACY_NAMES, LEGACY_MAX } from './entities.js';
import { decodeAs, rank, setDecoder } from './guess.js';

export { setDecoder };

export const LIMITS = {
  // file size: the text of a file is kept as one string while rows hold slices of it; a 62 MB export took about
  // 490 MiB in Node, so larger files are refused rather than risking the page's memory
  bytes: 64 * 1024 * 1024,
  depth: 256, // nested folder lists
  bookmarks: 1000000,
  folders: 200000,
};

// ---------------------------------------------------------------- character references
// HTML standard, 13.2.5.72-13.2.5.80; numeric references 0x80-0x9F are read as windows-1252 like a browser does.
const C1 = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];
const isAlnum = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
function numeric(n) {
  if (n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return '\ufffd';
  if (n >= 0x80 && n <= 0x9f) return String.fromCodePoint(C1[n - 0x80]);
  return String.fromCodePoint(n);
}
// Decodes the character references of s once (&amp;lt; gives &lt;). inAttr follows the attribute-value rule: a
// legacy name without ';' followed by '=' or a letter or digit stays as written (?a=1&copy=2 keeps its &copy).
export function unescapeHtml(s, inAttr = false) {
  let i = s.indexOf('&');
  if (i < 0) return s;
  // pieces are collected and joined in blocks: a long run of references (&amp;&amp;...) would otherwise build a
  // string of millions of parts
  const acc = [];
  let out = [], from = 0;
  for (; i >= 0; i = s.indexOf('&', i + 1)) {
    if (out.length >= 4096) { acc.push(out.join('')); out = []; }
    const c = s.charCodeAt(i + 1);
    if (c === 35) { // #
      let j = i + 2, hex = false;
      if (s[j] === 'x' || s[j] === 'X') { hex = true; j++; }
      const st = j;
      while (j < s.length && (hex ? /[0-9a-fA-F]/.test(s[j]) : s.charCodeAt(j) >= 48 && s.charCodeAt(j) <= 57)) j++;
      if (j === st) continue;
      const digits = s.slice(st, j).replace(/^0+/, '');
      const n = digits.length > 8 ? 0x110000 : parseInt(digits || '0', hex ? 16 : 10);
      if (s[j] === ';') j++;
      out.push(s.slice(from, i), numeric(n)); from = j; i = j - 1;
      continue;
    }
    if (!isAlnum(c)) continue;
    let j = i + 1;
    while (j < s.length && isAlnum(s.charCodeAt(j))) j++;
    const name = s.slice(i + 1, j);
    if (s[j] === ';' && ENTITIES.has(name)) { out.push(s.slice(from, i), ENTITIES.get(name)); from = j + 1; i = j; continue; }
    // longest legacy name that is a prefix of the run (HTML: &copy2024 is (c)2024 in text)
    let hit = '';
    for (let k = Math.min(name.length, LEGACY_MAX); k >= 2; k--) if (LEGACY_NAMES.has(name.slice(0, k))) { hit = name.slice(0, k); break; }
    if (!hit) continue;
    const after = i + 1 + hit.length;
    if (inAttr && (s[after] === '=' || isAlnum(s.charCodeAt(after)))) continue;
    out.push(s.slice(from, i), ENTITIES.get(hit)); from = after; i = after - 1;
  }
  acc.push(out.join(''), s.slice(from));
  return acc.join('');
}

// ---------------------------------------------------------------- bytes to text
const ascii = (b, from, to) => { let s = ''; for (let i = from; i < to && i < b.length; i++) s += String.fromCharCode(b[i]); return s; };
const LABELS = { 'utf-8': 'utf-8', utf8: 'utf-8', 'x-sjis': 'shift_jis', 'shift-jis': 'shift_jis', sjis: 'shift_jis', 'ks_c_5601-1987': 'euc-kr', cp949: 'euc-kr', 'windows-949': 'euc-kr', gb2312: 'gbk', 'iso-8859-1': 'windows-1252', 'us-ascii': 'windows-1252' };
function declaredCharset(b) {
  const head = ascii(b, 0, 2048);
  const m = /<meta\b[^>]*?charset\s*=\s*["']?\s*([A-Za-z0-9_.:-]+)/i.exec(head);
  return m ? m[1].toLowerCase() : null;
}
function validUtf8(b) {
  try { new TextDecoder('utf-8', { fatal: true }).decode(b); return true; } catch { return false; }
}
function hasHigh(b) { for (let i = 0; i < b.length; i++) if (b[i] > 127) return true; return false; }

// Text of the file and how its encoding was found. Order: byte order mark, <meta charset> in the first 2 KiB (only
// when the bytes fit it), valid UTF-8, otherwise a guess among legacy encodings (with a note).
function toText(b, notes) {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(b.subarray(3)), encoding: 'utf-8', by: 'bom' };
  if (b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(b.subarray(2)), encoding: 'utf-16le', by: 'bom' };
  if (b[0] === 0xfe && b[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(b.subarray(2)), encoding: 'utf-16be', by: 'bom' };
  const meta = declaredCharset(b);
  if (!hasHigh(b)) return { text: new TextDecoder('utf-8').decode(b), encoding: meta ? (LABELS[meta] || meta) : 'utf-8', by: 'ascii' };
  const utf8 = validUtf8(b);
  if (meta) {
    const enc = LABELS[meta] || meta;
    if (enc === 'utf-8' && utf8) return { text: new TextDecoder('utf-8').decode(b), encoding: 'utf-8', by: 'meta' };
    if (enc !== 'utf-8') {
      const t = decodeAs(b, enc);
      if (t !== null) return { text: t, encoding: enc, by: 'meta' };
    }
    notes.push({ code: 'charset-mismatch', declared: meta });
  }
  if (utf8) return { text: new TextDecoder('utf-8').decode(b), encoding: 'utf-8', by: 'utf-8-valid' };
  // mostly UTF-8 with a few broken bytes (a cut or edited file): read as UTF-8 with U+FFFD for the broken bytes when
  // they are at most 1 in 100 of the bytes above 0x7F, rather than reading the whole file in another encoding
  if (!meta || (LABELS[meta] || meta) === 'utf-8') {
    const t = new TextDecoder('utf-8').decode(b);
    let bad = 0, high = 0;
    for (let i = 0; i < t.length; i++) if (t.charCodeAt(i) === 0xfffd) bad++;
    for (let i = 0; i < b.length; i++) if (b[i] > 0x7f) high++;
    if (bad * 100 <= high) {
      const k = notes.findIndex((n) => n.code === 'charset-mismatch');
      if (k >= 0) notes.splice(k, 1);
      notes.push({ code: 'utf8-replaced', count: bad }); // count: U+FFFD characters in the text
      return { text: t, encoding: 'utf-8', by: 'utf-8-mostly' };
    }
  }
  const r = rank([b]).filter((x) => x.encoding !== 'utf-8');
  const best = r.find((x) => x.valid);
  if (best) {
    notes.push({ code: 'encoding-guessed', encoding: best.encoding, scores: r.filter((x) => x.valid).map(({ encoding, score }) => ({ encoding, score: Math.round(score * 1000) / 1000 })) });
    return { text: decodeAs(b, best.encoding), encoding: best.encoding, by: 'guess' };
  }
  notes.push({ code: 'encoding-replaced' });
  return { text: new TextDecoder('utf-8').decode(b), encoding: 'utf-8', by: 'replacement' };
}

// ---------------------------------------------------------------- dates
const Y2100 = 4102444800;
const WEBKIT_OFFSET = 11644473600; // seconds from 1601-01-01 to 1970-01-01
// Seconds since 1970 from an ADD_DATE-like value. Values written in milliseconds (13 digits), microseconds (16) or
// microseconds since 1601 (17) are told apart by their size and turned into seconds; the unit is counted in units.
function toSeconds(v, units) {
  if (v === undefined) return null;
  const t = v.trim();
  if (!/^-?\d+(\.\d+)?$/.test(t)) { units.invalid++; return null; }
  const n = Number(t);
  if (n === 0) return null;
  if (n < 0) { units.invalid++; return null; }
  let s = n, unit = 'seconds';
  if (n >= 1e16) { s = n / 1e6 - WEBKIT_OFFSET; unit = 'webkit'; } else if (n >= 1e15) { s = n / 1e6; unit = 'microseconds'; } else if (n >= 1e12) { s = n / 1e3; unit = 'milliseconds'; }
  if (s <= 0 || s >= Y2100) { units.outOfRange++; return null; }
  units[unit]++;
  return Math.floor(s);
}
export const toIso = (sec) => sec == null ? '' : new Date(sec * 1000).toISOString().replace('.000Z', 'Z');

// ---------------------------------------------------------------- URLs
// The C0 controls and spaces at both ends are taken off by two indexes: the pattern of a run of them at either end
// (^ or $ with [\u0000-\u0020]+) looked at a run inside the address from each of its places to its end (the square of
// the run's length)
export function trimC0(s) {
  let a = 0, b = s.length;
  while (a < b && s.charCodeAt(a) <= 0x20) a++;
  while (b > a && s.charCodeAt(b - 1) <= 0x20) b--;
  return a === 0 && b === s.length ? s : s.slice(a, b);
}
// Scheme and kind of an address, read the way a browser's URL parser reads it: leading and trailing C0 controls and
// spaces are dropped and tabs and line breaks are removed anywhere (java<TAB>script: is javascript:). The engine never
// opens or runs an address; kind is a label for the caller ('script' and 'data' must not become links).
export function classify(url) {
  const u = trimC0(url.replace(/[\t\n\r]/g, ''));
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(u);
  const scheme = m ? m[1].toLowerCase() : '';
  let kind = 'other';
  if (scheme === 'http' || scheme === 'https') kind = 'web';
  else if (scheme === 'javascript' || scheme === 'vbscript' || scheme === 'livescript') kind = 'script';
  else if (scheme === 'data' || scheme === 'blob') kind = 'data';
  else if (scheme === 'file') kind = 'file';
  else if (scheme === 'place') kind = 'query';
  else if (scheme === 'ftp') kind = 'ftp';
  else if (scheme === 'mailto') kind = 'mail';
  else if (['chrome', 'edge', 'about', 'opera', 'vivaldi', 'brave', 'moz-extension', 'chrome-extension', 'resource', 'view-source'].includes(scheme)) kind = 'browser';
  else if (!scheme) kind = u ? 'relative' : 'empty';
  return { scheme, kind };
}

// A value a spreadsheet may take as a formula when written to CSV or a cell: it starts with =, +, -, @, a tab or CR.
export const formulaLike = (v) => /^[=+\-@\t\r]/.test(v);

// Key that two addresses share when they are taken as the same bookmark. Rules (options in brackets):
// surrounding spaces are dropped; scheme and host are compared without case; the default port (:80 for http,
// :443 for https) is dropped; an empty path is '/'; [trailingSlash: false] a '/' at the end of the path is dropped;
// [fragment: false] '#...' is dropped. Everything else, including percent-encoding and query order, must be equal.
export function urlKey(url, { fragment = true, trailingSlash = false } = {}) {
  let u = url.trim();
  if (!fragment) { const h = u.indexOf('#'); if (h >= 0) u = u.slice(0, h); }
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)(.*)$/s.exec(u);
  if (!m) return u.replace(/^[A-Za-z][A-Za-z0-9+.-]*:/, (s) => s.toLowerCase());
  const scheme = m[1].toLowerCase();
  let auth = m[2];
  const at = auth.lastIndexOf('@');
  const user = at >= 0 ? auth.slice(0, at + 1) : '';
  let host = (at >= 0 ? auth.slice(at + 1) : auth).toLowerCase();
  if ((scheme === 'http' && host.endsWith(':80')) || (scheme === 'https' && host.endsWith(':443'))) host = host.replace(/:\d+$/, '');
  let rest = m[3];
  const q = rest.search(/[?#]/);
  let path = q < 0 ? rest : rest.slice(0, q);
  const tail = q < 0 ? '' : rest.slice(q);
  if (!path) path = '/';
  if (!trailingSlash && path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return `${scheme}://${user}${host}${path}${tail}`;
}

// Marks rows whose addresses share a key: row.duplicate = { group, count, nth } (nth from 1 in row order), or null.
// Returns the number of groups. Rows of type 'script' and 'data' take part like any other.
export function markDuplicates(rows, options = {}) {
  const groups = new Map();
  for (const r of rows) {
    const k = urlKey(r.url, options);
    if (!k) { r.duplicate = null; continue; }
    let g = groups.get(k);
    if (!g) groups.set(k, g = []);
    g.push(r);
  }
  let n = 0;
  for (const g of groups.values()) {
    if (g.length < 2) { g[0].duplicate = null; continue; }
    n++;
    g.forEach((r, i) => { r.duplicate = { group: n, count: g.length, nth: i + 1 }; });
  }
  return n;
}

// ---------------------------------------------------------------- tokens
const STRUCT = new Set(['dt', 'dl', 'dd', 'h3', 'hr', 'a', 'h1']);
const KNOWN_ROW = new Set(['HREF', 'ADD_DATE', 'LAST_MODIFIED', 'LAST_VISIT', 'ICON', 'ICON_URI', 'TAGS', 'SHORTCUTURL']);
const KNOWN_FOLDER = new Set(['ADD_DATE', 'LAST_MODIFIED', 'PERSONAL_TOOLBAR_FOLDER', 'UNFILED_BOOKMARKS_FOLDER']);
const isSpace = (c) => c === 32 || c === 9 || c === 10 || c === 12 || c === 13;
const isLetter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

// Reads the attributes of a start tag from s[i] (just after the tag name) to its '>'. Returns { attrs, raw, end }
// where attrs maps upper-case names to [start, end] of the value in s (values are sliced only when needed: an ICON
// value can be large), and end is the index after '>'. The first of two attributes with the same name wins.
function readAttrs(s, i, st) {
  const attrs = new Map();
  const n = s.length;
  for (;;) {
    while (i < n && (isSpace(s.charCodeAt(i)) || s[i] === '/')) i++;
    if (i >= n) return { attrs, end: n };
    if (s[i] === '>') return { attrs, end: i + 1 };
    const ns = i;
    while (i < n && !isSpace(s.charCodeAt(i)) && s[i] !== '=' && s[i] !== '>' && s[i] !== '/') i++;
    if (i === ns) i++; // a lone '=' where a name was expected
    const name = s.slice(ns, i).toUpperCase();
    let j = i;
    while (j < n && isSpace(s.charCodeAt(j))) j++;
    let v = null;
    if (s[j] === '=') {
      j++;
      while (j < n && isSpace(s.charCodeAt(j))) j++;
      const q = s[j];
      if (q === '"' || q === "'") {
        const e = s.indexOf(q, j + 1);
        if (e < 0) { // no closing quote: the value runs to the next '>' (the rest of the file would be lost)
          const g = s.indexOf('>', j + 1);
          st.unclosedQuote++;
          v = [j + 1, g < 0 ? n : g]; i = g < 0 ? n : g;
        } else { v = [j + 1, e]; i = e + 1; }
      } else {
        const vs = j;
        while (j < n && !isSpace(s.charCodeAt(j)) && s[j] !== '>') j++;
        v = [vs, j]; i = j;
      }
    }
    if (name && !attrs.has(name)) attrs.set(name, v || [i, i]);
  }
}

// ---------------------------------------------------------------- open
// A folder's path is computed from its parents when asked for, so that deep trees do not hold one array per folder.
class Folder {
  constructor(fields, parent) { Object.assign(this, fields); Object.defineProperty(this, 'parentFolder', { value: parent, enumerable: false }); }
  get path() { const p = []; for (let f = this; f; f = f.parentFolder) p.unshift(f.title); return p; }
  toJSON() { return { ...this, path: this.path }; }
}
const NO_FOLDERS = Object.freeze([]);
const NO_TAGS = Object.freeze([]);
const NO_ATTRS = Object.freeze({});
const FORMULA = new Map(); // the eight possible formulaLike objects, shared by all rows
const formulaFlags = (title, url, folders) => {
  const k = (title ? 4 : 0) | (url ? 2 : 0) | (folders ? 1 : 0);
  if (!FORMULA.has(k)) FORMULA.set(k, Object.freeze({ title, url, folders }));
  return FORMULA.get(k);
};

function refuse(code, message, extra) { return { error: { code, message, ...extra } }; }

function sniff(b) {
  let i = 0;
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3;
  while (i < b.length && isSpace(b[i])) i++;
  const head = ascii(b, i, i + 4096);
  if (ascii(b, 0, 8) === 'mozLz40\0') return refuse('jsonlz4', 'This is a compressed Firefox bookmark backup (.jsonlz4); this engine does not read it.');
  if (ascii(b, 0, 8) === 'bplist00') return refuse('plist', 'This is a binary property list (for example Safari Bookmarks.plist); this engine does not read it.');
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return refuse('zip', 'This is a ZIP archive; unpack it and choose the bookmarks .html file inside.');
  if (ascii(b, 0, 5) === 'SQLit') return refuse('sqlite', 'This is a database file (for example places.sqlite); this engine does not read it.');
  if (head[0] === '{' || head[0] === '[') {
    if (/"roots"\s*:/.test(head) && /"(checksum|version)"\s*:/.test(ascii(b, i, i + 65536))) return refuse('json-chromium', 'This is the JSON bookmark file of a Chromium browser (named Bookmarks); this engine reads only bookmarks .html exports.');
    if (/text\/x-moz-place/.test(head)) return refuse('json-firefox', 'This is a Firefox JSON bookmark backup; this engine reads only bookmarks .html exports.');
    return refuse('json', 'This is a JSON file; this engine reads only bookmarks .html exports.');
  }
  return null;
}

// open(bytes, options) -> { rows, folders, notes, encoding, heading, title, stats } | { error: { code, message } }
// bytes: Uint8Array or ArrayBuffer. options: { source, limits, duplicates: { fragment, trailingSlash } }.
export function open(bytes, options = {}) {
  try {
    return read(bytes, options);
  } catch (e) {
    // the reader is written not to throw; this keeps a broken file from ending in an exception anyway
    return refuse('internal', 'The file could not be read.', { detail: String(e && e.message || e) });
  }
}

function read(bytes, options) {
  const b = bytes instanceof Uint8Array ? bytes : bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : null;
  if (!b) return refuse('bad-input', 'open() takes a Uint8Array or an ArrayBuffer.');
  const lim = { ...LIMITS, ...(options.limits || {}) };
  if (b.length === 0) return refuse('empty', 'The file is empty.');
  if (b.length > lim.bytes) return refuse('too-large', `The file is larger than ${lim.bytes} bytes.`, { limit: lim.bytes });
  const other = sniff(b);
  if (other) return other;
  const notes = [];
  const dec = toText(b, notes);
  const s = dec.text;
  const hasDoctype = /<!DOCTYPE\s+NETSCAPE-Bookmark-file-1\s*>/i.test(s.slice(0, 4096));
  if (!hasDoctype) {
    if (!/<dt[\s>][\s\S]{0,64}?<a[\s>]/i.test(s)) return refuse('not-bookmarks', 'This file is not a bookmarks .html export (no NETSCAPE-Bookmark-file-1 header and no bookmark links).');
    notes.push({ code: 'no-doctype' });
  }

  const st = { unclosedQuote: 0, unclosedComment: false, extraClose: 0, separators: 0, icons: 0, iconBytes: 0, descriptions: 0 };
  const units = { seconds: 0, milliseconds: 0, microseconds: 0, webkit: 0, invalid: 0, outOfRange: 0 };
  const rows = [], folders = [];
  const stack = []; // { folder } per open <DL>; folder null for lists that belong to no H3 (the root)
  const path = []; // names of the open folders
  const open = []; // the open folders
  const shared = []; // per open folder: the frozen copy of path that its rows share (made at the first row)
  let pending = null; // folder whose <DL> has not come yet
  let last = null; // the row or folder a <DD> describes
  let collect = null; // { kind: 'a'|'h3'|'h1'|'dd'|'title', parts: [], target }
  let heading = null, title = null, cspMeta = false;
  const attr = (a, name) => { const v = a.get(name); return v ? s.slice(v[0], v[1]) : undefined; };
  const finish = () => {
    if (!collect) return null;
    const c = collect; collect = null;
    let t = unescapeHtml((c.chunks ? c.chunks.join('') : '') + c.parts.join(''));
    // trim() takes off the same characters as \s (white space and line ends) without /^\s+|\s+$/g's look from each
    // place of a long run of spaces inside the text to its end
    if (c.kind === 'dd' || !c.closed) t = t.trim();
    if (c.kind === 'a') c.target.title = t;
    else if (c.kind === 'h3') c.target.title = t;
    else if (c.kind === 'h1') heading = t;
    else if (c.kind === 'title') title = t;
    else if (c.kind === 'dd') { if (c.target) { c.target.description = t; st.descriptions++; } }
    return t;
  };
  const n = s.length;
  let pos = 0;
  while (pos < n) {
    const lt = s.indexOf('<', pos);
    const textEnd = lt < 0 ? n : lt;
    if (collect && textEnd > pos) collect.parts.push(s.slice(pos, textEnd));
    if (collect && collect.parts.length >= 8192) { (collect.chunks ||= []).push(collect.parts.join('')); collect.parts = []; }
    if (lt < 0) break;
    pos = lt;
    const c1 = s.charCodeAt(lt + 1);
    if (c1 === 33 || c1 === 63) { // <! or <?
      if (s.startsWith('<!--', lt)) {
        const e = s.indexOf('-->', lt + 4);
        if (e < 0) { st.unclosedComment = true; pos = n; } else pos = e + 3;
      } else { const e = s.indexOf('>', lt); pos = e < 0 ? n : e + 1; }
      continue;
    }
    const close = c1 === 47;
    const ns = lt + (close ? 2 : 1);
    if (!isLetter(s.charCodeAt(ns))) { if (collect) collect.parts.push('<'); pos = lt + 1; continue; }
    let ne = ns;
    while (ne < n && !isSpace(s.charCodeAt(ne)) && s[ne] !== '>' && s[ne] !== '/') ne++;
    const name = s.slice(ns, ne).toLowerCase();
    let a = null;
    if (close) { const e = s.indexOf('>', ne); pos = e < 0 ? n : e + 1; } else { const r = readAttrs(s, ne, st); a = r.attrs; pos = r.end; }

    // text being collected ends at its closing tag or at the next structural tag
    if (collect) {
      const k = collect.kind;
      if (close && (name === k || (k === 'title' && name === 'title'))) { collect.closed = true; finish(); continue; }
      if (STRUCT.has(name) || (close && name === 'dl')) finish();
      else continue; // other tags inside a title (<b> ...) are skipped; their text is kept
    }
    if (close) {
      if (name === 'dl') {
        if (pending) pending = null;
        if (stack.length) { const f = stack.pop(); if (f.folder) { path.pop(); open.pop(); shared.pop(); } } else st.extraClose++;
        last = null;
      }
      continue;
    }
    switch (name) {
      case 'title': collect = { kind: 'title', parts: [] }; break;
      case 'h1': collect = { kind: 'h1', parts: [] }; break;
      case 'meta': if (/content-security-policy/i.test(attr(a, 'HTTP-EQUIV') || '')) cspMeta = true; break;
      case 'dl': {
        if (stack.length >= lim.depth) return refuse('too-deep', `Folders are nested more than ${lim.depth} levels deep.`, { limit: lim.depth });
        if (pending) { stack.push({ folder: pending }); path.push(pending.title); open.push(pending); shared.push(null); pending.list = true; pending = null; } else stack.push({ folder: null });
        last = null;
        break;
      }
      case 'h3': {
        pending = null;
        if (folders.length >= lim.folders) return refuse('too-many-folders', `The file has more than ${lim.folders} folders.`, { limit: lim.folders });
        const f = new Folder({ index: folders.length, title: '', depth: path.length + 1, added: toSeconds(attr(a, 'ADD_DATE'), units), modified: toSeconds(attr(a, 'LAST_MODIFIED'), units), toolbar: a.has('PERSONAL_TOOLBAR_FOLDER') && !/^false$/i.test(attr(a, 'PERSONAL_TOOLBAR_FOLDER')), unfiled: a.has('UNFILED_BOOKMARKS_FOLDER') && !/^false$/i.test(attr(a, 'UNFILED_BOOKMARKS_FOLDER')), bookmarks: 0, subfolders: 0, list: false, attrs: NO_ATTRS }, open.length ? open[open.length - 1] : null);
        for (const [k, v] of a) if (!KNOWN_FOLDER.has(k)) { if (f.attrs === NO_ATTRS) f.attrs = {}; f.attrs[k] = unescapeHtml(s.slice(v[0], v[1]), true); }
        const parent = stack.length && stack[stack.length - 1].folder;
        if (parent) parent.subfolders++;
        folders.push(f);
        pending = f; last = f;
        collect = { kind: 'h3', parts: [], target: f };
        break;
      }
      case 'a': {
        pending = null;
        if (rows.length >= lim.bookmarks) return refuse('too-many-bookmarks', `The file has more than ${lim.bookmarks} bookmarks.`, { limit: lim.bookmarks });
        const url = a.has('HREF') ? unescapeHtml(attr(a, 'HREF'), true) : '';
        const ic = a.get('ICON'), iu = a.get('ICON_URI');
        const tags = a.has('TAGS') ? unescapeHtml(attr(a, 'TAGS'), true).split(',').map((x) => x.trim()).filter(Boolean) : NO_TAGS;
        const parent = stack.length ? stack[stack.length - 1].folder : null;
        const row = {
          index: rows.length, title: '', url, ...classify(url), folders: path.length ? (shared[shared.length - 1] ||= Object.freeze(path.slice())) : NO_FOLDERS, folder: parent ? parent.index : -1,
          added: toSeconds(attr(a, 'ADD_DATE'), units), modified: toSeconds(attr(a, 'LAST_MODIFIED'), units), visited: toSeconds(attr(a, 'LAST_VISIT'), units),
          tags, keyword: a.has('SHORTCUTURL') ? unescapeHtml(attr(a, 'SHORTCUTURL'), true) : '', description: '',
          hasIcon: !!(ic || iu), iconBytes: ic ? ic[1] - ic[0] : 0, iconUriBytes: iu ? iu[1] - iu[0] : 0, hasHref: a.has('HREF'), attrs: NO_ATTRS,
        };
        for (const [k, v] of a) if (!KNOWN_ROW.has(k)) { if (row.attrs === NO_ATTRS) row.attrs = {}; row.attrs[k] = unescapeHtml(s.slice(v[0], v[1]), true); }
        if (row.hasIcon) { st.icons++; st.iconBytes += row.iconBytes; }
        if (parent) parent.bookmarks++;
        if (options.source !== undefined) row.source = options.source;
        rows.push(row);
        last = row;
        collect = { kind: 'a', parts: [], target: row };
        break;
      }
      case 'dd': collect = { kind: 'dd', parts: [], target: last }; last = null; break;
      case 'hr': pending = null; st.separators++; last = null; break;
      default: break; // dt, p and anything else carry no data here
    }
  }
  if (collect) finish();
  if (!rows.length && !folders.length && !hasDoctype) return refuse('not-bookmarks', 'No bookmarks were found in this file.');

  // notes
  if (stack.length) notes.push({ code: 'unclosed-lists', count: stack.length });
  if (st.extraClose) notes.push({ code: 'extra-list-close', count: st.extraClose });
  if (st.unclosedQuote) notes.push({ code: 'unclosed-quote', count: st.unclosedQuote });
  if (st.unclosedComment) notes.push({ code: 'unclosed-comment' });
  for (const u of ['milliseconds', 'microseconds', 'webkit']) if (units[u]) notes.push({ code: `dates-in-${u}`, count: units[u] });
  if (units.invalid) notes.push({ code: 'dates-invalid', count: units.invalid });
  if (units.outOfRange) notes.push({ code: 'dates-out-of-range', count: units.outOfRange });
  const empty = folders.filter((f) => !f.bookmarks && !f.subfolders);
  if (empty.length) notes.push({ code: 'empty-folders', count: empty.length });
  if (st.separators) notes.push({ code: 'separators', count: st.separators });
  if (st.icons) notes.push({ code: 'icons', count: st.icons, bytes: st.iconBytes });
  const top = rows.filter((r) => r.folder === -1).length;
  if (top) notes.push({ code: 'top-level-bookmarks', count: top });
  const noHref = rows.filter((r) => !r.hasHref).length;
  if (noHref) notes.push({ code: 'missing-href', count: noHref });
  const noDate = rows.filter((r) => r.added === null).length;
  if (noDate) notes.push({ code: 'missing-add-date', count: noDate });
  // cells a spreadsheet could take as formulas (folder paths are shared arrays: each is checked once)
  const pathFormula = new Map();
  let formulaRows = 0;
  for (const r of rows) {
    let fp = pathFormula.get(r.folders);
    if (fp === undefined) { fp = r.folders.some(formulaLike); pathFormula.set(r.folders, fp); }
    r.formulaLike = formulaFlags(formulaLike(r.title), formulaLike(r.url), fp);
    if (r.formulaLike.title || r.formulaLike.url || fp) formulaRows++;
  }
  if (formulaRows) notes.push({ code: 'formula-like-cells', rows: formulaRows });
  const dupGroups = markDuplicates(rows, options.duplicates);
  if (dupGroups) notes.push({ code: 'duplicate-urls', groups: dupGroups, rows: rows.filter((r) => r.duplicate).length });
  for (const f of folders) { delete f.list; }

  return {
    rows, folders, notes, title, heading,
    encoding: dec.encoding, encodingFrom: dec.by,
    hints: { doctype: hasDoctype, cspMeta },
    stats: { bookmarks: rows.length, folders: folders.length, emptyFolders: empty.length, separators: st.separators, icons: st.icons, iconBytes: st.iconBytes, descriptions: st.descriptions, maxDepth: folders.reduce((m, f) => Math.max(m, f.depth), 0), bytes: b.length },
  };
}

// Puts several opened files into one list: each row gets source (the name given) and duplicates are marked across
// files. docs: [{ name, doc }] where doc is a result of open() (error results are skipped and listed in skipped).
export function merge(list, options = {}) {
  const rows = [], skipped = [];
  for (const { name, doc } of list) {
    if (!doc || doc.error) { skipped.push({ name, error: doc && doc.error }); continue; }
    for (const r of doc.rows) rows.push({ ...r, index: rows.length, source: name });
  }
  const groups = markDuplicates(rows, options.duplicates);
  return { rows, skipped, duplicateGroups: groups };
}
