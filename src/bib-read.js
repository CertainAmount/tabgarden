// BibTeX to CSV or Excel: the reader of .bib files. No DOM here: the page's worker (src/bib-worker.js) and the Node
// tests (tests/bibtex.mjs) use it.
//
// Several files are read in order as one file: an @string of the
// first counts in the second, a crossref may name an entry of another file, and a key given twice is found across them.
//
// The rules, the same as the page's text and as the second reader research/bibtex-to-csv/check.py (written apart):
// - Bytes: a UTF-8 byte order mark, or UTF-16 with its byte order mark; else UTF-8 when every byte sequence is valid;
//   else Windows-1252 (WHATWG's table, by hand: a browser's own decoder of that name reads 0x80-0x9F otherwise after a
//   run of ASCII). CR LF and CR are line ends.
// - An entry starts with "@", a name and "{" or "(" (spaces may come between them); everything else outside entries is
//   passed over (a stretch that is not blank counts as a block of text). @comment and @preamble blocks are passed over
//   and counted; @string defines an abbreviation (its name in any case); every other name is an entry.
// - Inside an entry: the citation key up to "," (or the closing mark), then fields "name = value" separated by ",".
//   A value is parts joined by "#": {braced text}, "quoted text" (braces in it balanced), a number, or an abbreviation
//   (jan to dec are January to December). Braces are counted whatever comes before them (a backslash too). An
//   abbreviation not defined before it is used stays as its name and is listed.
// - A line that starts (after spaces) with "@name{" or "@name(" while an entry is still open ends that entry: it is
//   not read, it is listed with its line, and reading goes on from that line. Any other mistake in an entry does the
//   same: reading goes on at the next line that starts that way. Braces nested deeper than LIMITS.depth: not read.
//   An @string, @preamble or @comment block with such a mistake is listed the same way and counted apart (not an entry).
// - The same key twice (any case): both rows stay, the later one is listed. A field twice in one entry: the first is
//   used, the later listed. crossref: the fields an entry does not have come from the entry it names (by key in any
//   case, the first of that key, with what that one took from its own crossref), under the same name; for the pairs
//   of types in TITLE_TO (the biblatex manual's table of default inheritance, appendix B, the rows that end in
//   booktitle) the title fields go to booktitle, booksubtitle and booktitleaddon instead, after the fields of the same
//   name, and shorttitle, sorttitle, indextitle and indexsorttitle are not copied. A key not found, or a ring, copies
//   nothing and is listed. A year that is not only digits is listed.
// - Cells: src/bib-tex.js (LaTeX to text, names split at " and ").
//
// Nothing here recurses on the file's nesting: the reading of values counts braces in a loop. Every limit is checked
// before the thing it limits is made (src/heavy.js tally): the bytes of the files, the entries, the characters of all
// values after abbreviations are put in (an @string built from itself with "#" doubles at each step), the different
// field names, the depth of braces.
import { tally, LimitError } from './heavy.js';
import { cellOf, namesOf, AS_WRITTEN } from './bib-tex.js';

const MiB = 1048576;
// fileBytes, totalBytes: the bytes of one file and of all files of a choice; entries: entries read (and not read) in
// all; chars: characters of all values with their abbreviations put in, and of the @string definitions; fields: the
// different field names (each a column); depth: braces inside one value; listed: problems kept to list (the first
// found; all are counted), the most the Problems sheet shows. Measured 2026-12-17 in Node
// (research/bibtex-to-csv/limits.csv and measure.csv).
export const LIMITS = { fileBytes: 64 * MiB, totalBytes: 64 * MiB, entries: 400000, chars: 96 * MiB, fields: 1000, depth: 100, listed: 10000 };
export const CELL = 32767; // characters of an Excel cell; a longer value is cut there in both copies and counted

export class BibError extends Error { constructor(code, info = {}) { super(code); this.name = 'BibError'; this.code = code; this.info = info; } }
class Bad { constructor(why, at, deep = false) { this.why = why; this.at = at; this.deep = deep; } } // a mistake inside one entry (not an Error: no stack is made)

// ---------- bytes to text ----------
// WHATWG windows-1252 for 0x80-0x9F (the five it leaves undefined are the C1 code points of the same value)
const W1252 = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];
export function decode(bytes) {
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(b.subarray(3)), encoding: 'utf-8' };
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder('utf-16le', { ignoreBOM: true }).decode(b.subarray(2)), encoding: 'utf-16' };
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return { text: new TextDecoder('utf-16be', { ignoreBOM: true }).decode(b.subarray(2)), encoding: 'utf-16' };
  try { return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b), encoding: 'utf-8' }; } catch { /* not UTF-8 */ }
  const parts = [], codes = new Uint16Array(8192);
  for (let i = 0; i < b.length; i += 8192) {
    const n = Math.min(8192, b.length - i);
    for (let k = 0; k < n; k++) { const x = b[i + k]; codes[k] = x >= 0x80 && x <= 0x9f ? W1252[x - 0x80] : x; }
    parts.push(String.fromCharCode.apply(null, n === 8192 ? codes : codes.subarray(0, n)));
  }
  return { text: parts.join(''), encoding: 'windows-1252' };
}

// ---------- the counts ----------
// every count of the reader (tests/stats-notes.mjs: each is said on the page or named as quiet in TOOL_TESTS)
export const newCounts = () => ({ entries: 0, unreadable: 0, badBlocks: 0, blocks: 0, strings: 0, duplicates: 0, repeated: 0, undefined: 0, missing: 0, loops: 0, years: 0,
  inherited: 0, inheritedFields: 0, math: 0, commands: 0, cut: 0, renamed: 0, latin: 0, deep: 0, etal: 0, problemsFound: 0 });
// kinds of problem, in the order a line's problems are listed
export const KINDS = ['unreadable', 'block', 'undefined', 'repeated', 'duplicate', 'missing', 'loop', 'year'];

// the characters of a .bib that are spaces (line ends made LF first): no other character is a space here
const isWs = (c) => c === 32 || c === 9 || c === 10 || c === 11 || c === 12;
// a name (of an entry type, a field or an abbreviation): what is not a space nor one of " # % ' ( ) , = { }
const NAME_STOP = new Uint8Array(128);
for (const c of ' \t\n\v\f"#%\'(),={}') NAME_STOP[c.charCodeAt(0)] = 1;
const isName = (c) => c >= 128 || !NAME_STOP[c];
// a key ends at a space or one of , { } ( ) " # =
const KEY_STOP = new Uint8Array(128);
for (const c of ' \t\n,{}()"#=') KEY_STOP[c.charCodeAt(0)] = 1;
const MONTHS = [['jan', 'January'], ['feb', 'February'], ['mar', 'March'], ['apr', 'April'], ['may', 'May'], ['jun', 'June'],
  ['jul', 'July'], ['aug', 'August'], ['sep', 'September'], ['oct', 'October'], ['nov', 'November'], ['dec', 'December']];

// ---------- reading ----------
// new BibReader({ limits }) … read(name, bytes, onProgress) for each file … then done() -> the result (below).
// read() throws BibError for a file over a limit (the files read before it stay read; the page names the file).
export class BibReader {
  constructor({ limits = LIMITS } = {}) {
    this.L = limits;
    this.t = tally({ bytes: { limit: limits.totalBytes, code: 'total-bytes' }, entries: { limit: limits.entries, code: 'entries' }, chars: { limit: limits.chars, code: 'chars' } });
    this.macros = new Map(MONTHS);
    this.entries = []; // { file, line, key, type, fields: Map(name -> raw value) }
    this.problems = []; // [file, line, key, kind, detail]
    this.counts = newCounts();
    this.files = []; // { name, encoding, bytes, entries }
    this.fieldNames = new Set();
  }
  problem(file, line, key, kind, detail) {
    this.counts.problemsFound++;
    if (this.problems.length < this.L.listed) this.problems.push([file, line, key, kind, detail]);
  }
  read(name, bytes, onProgress = null) {
    if (bytes.length > this.L.fileBytes) throw new BibError('file-bytes', { limit: this.L.fileBytes });
    try {
      this.t.add('bytes', bytes.length);
      const { text: raw, encoding } = decode(bytes);
      if (encoding === 'windows-1252') this.counts.latin++;
      const f = this.files.length, before = this.entries.length;
      this.files.push({ name, encoding, bytes: bytes.length, entries: 0, unread: 0 });
      const text = raw.indexOf('\r') < 0 ? raw : raw.replace(/\r\n?/g, '\n');
      new FileReading(this, f, text, onProgress).all();
      this.files[f].entries = this.entries.length - before;
    } catch (e) {
      if (e instanceof LimitError) throw new BibError(e.code, { limit: e.info.limit });
      if (e instanceof RangeError) throw new BibError('memory');
      throw e;
    }
  }
  done() { return finish(this); }
}

const TICK = 1 << 18; // characters between two progress reports
const HEAD = /@[ \t\n\v\f]*([A-Za-z][^ \t\n\v\f"#%'(),={}]*)[ \t\n\v\f]*([{(])/y;
const LINE_HEAD = /[ \t\v\f]*@[ \t\n\v\f]*[A-Za-z][^ \t\n\v\f"#%'(),={}]*[ \t\n\v\f]*[{(]/y;
// where the name after the "@" at `at` ends (the "@" itself and its spaces when no letter starts a name). When no
// entry starts at that "@", none starts at an "@" inside that name either: "@" is a name character, so the name after
// such an "@" ends at the same place, with the same character after it. Only an "@" that is the name's last character
// can start one (spaces may follow it: "x@a@ article{…"), so the search goes on there, else past the name: a run like
// "@a@a@a…" is gone through once, not once per "@".
function nameEnd(s, at) {
  const n = s.length;
  let i = at + 1;
  while (i < n && isWs(s.charCodeAt(i))) i++;
  const c = s.charCodeAt(i);
  if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122))) return at + 1;
  while (i < n && isName(s.charCodeAt(i))) i++;
  return s.charCodeAt(i - 1) === 64 ? i - 1 : i; // (a letter comes first, so this is past `at`)
}

class FileReading {
  constructor(r, f, text, onProgress) {
    this.r = r; this.f = f; this.s = text; this.n = text.length; this.onProgress = onProgress;
    this.line = 1; this.lineAt = 0; // the line of position lineAt (lines are counted forward only)
    this.told = 0;
    this.key = '';
  }
  // the line of position i (i never goes back between calls: entries are met in order)
  lineOf(i) {
    const s = this.s;
    let k = this.lineAt;
    if (i < k) { k = 0; this.line = 1; } // (not reached: kept so a wrong call gives a right answer)
    let n = this.line;
    for (;;) { const nl = s.indexOf('\n', k); if (nl < 0 || nl >= i) break; n++; k = nl + 1; }
    this.line = n; this.lineAt = k;
    return n;
  }
  tell(i) { if (this.onProgress && i - this.told >= TICK) { this.told = i; this.onProgress(i, this.n, this.r.entries.length); } }
  ws(i) { const s = this.s; while (i < this.n && isWs(s.charCodeAt(i))) i++; return i; }
  // a line that starts a new entry at i (the first character of a line), past the entry that starts at `start`
  lineEntry(i, start) { if (i <= start) return false; LINE_HEAD.lastIndex = i; return LINE_HEAD.test(this.s); }
  // the "@" of the next line that starts an entry, after position `start`; the end of the text when there is none
  next(start) {
    const s = this.s;
    let nl = s.indexOf('\n', start);
    while (nl >= 0) {
      LINE_HEAD.lastIndex = nl + 1;
      if (LINE_HEAD.test(s)) return s.indexOf('@', nl + 1);
      nl = s.indexOf('\n', nl + 1);
    }
    return this.n;
  }
  all() {
    const r = this.r, s = this.s, n = this.n;
    let pos = 0;
    for (;;) {
      let at = s.indexOf('@', pos), m = null;
      while (at >= 0) { HEAD.lastIndex = at; m = HEAD.exec(s); if (m) break; at = s.indexOf('@', nameEnd(s, at)); }
      // the text before it: a block of text when it is not blank
      const end = m ? at : n;
      for (let k = pos; k < end; k++) if (!isWs(s.charCodeAt(k))) { r.counts.blocks++; break; }
      if (!m) break;
      this.tell(at);
      const kind = m[1].toLowerCase(), close = m[2] === '{' ? 125 : 41, line = this.lineOf(at);
      const block = kind === 'comment' || kind === 'preamble' || kind === 'string';
      this.key = block ? '@' + kind : '';
      const after = HEAD.lastIndex;
      try {
        if (kind === 'comment' || kind === 'preamble') { pos = this.block(after, close, at); r.counts.blocks++; } else if (kind === 'string') pos = this.string(after, close, at, line);
        else pos = this.entry(after, close, at, kind, line);
      } catch (e) {
        if (!(e instanceof Bad)) throw e;
        if (e.deep) r.counts.deep++;
        if (block) { r.counts.badBlocks++; r.problem(this.f, line, this.key, 'block', e.why); } else {
          r.counts.unreadable++; r.files[this.f].unread++;
          r.t.add('entries', 1);
          r.problem(this.f, line, this.key, 'unreadable', e.why);
        }
        pos = this.next(at + 1);
      }
    }
    if (this.onProgress) this.onProgress(n, n, r.entries.length);
  }
  block(i, close, start) {
    const s = this.s, n = this.n;
    let depth = 0;
    for (; i < n; i++) {
      const c = s.charCodeAt(i);
      if (c === 10) { if (this.lineEntry(i + 1, start)) throw new Bad('not closed before the next entry', i + 1); } else if (c === 123) depth++;
      else if (c === 125) { if (depth === 0 && close === 125) return i + 1; depth--; } else if (c === 41 && depth === 0 && close === 41) return i + 1;
    }
    throw new Bad('not closed before the end of the file', i);
  }
  // a value: [text, undefined names, next index]
  value(i, start) {
    const r = this.r, s = this.s, n = this.n, D = r.L.depth;
    const parts = [], undef = [];
    let size = 0;
    for (;;) {
      i = this.ws(i);
      if (i >= n) throw new Bad('not closed before the end of the file', i);
      const c = s.charCodeAt(i);
      if (c === 123 || c === 34) { // { or "
        let depth = c === 123 ? 1 : 0, j = i + 1;
        for (;; j++) {
          if (j >= n) throw new Bad('not closed before the end of the file', j);
          const d = s.charCodeAt(j);
          if (d === 10) { if (this.lineEntry(j + 1, start)) throw new Bad('not closed before the next entry', j + 1); } else if (d === 123) { if (++depth > D) throw new Bad(`braces nested deeper than ${D} levels`, j, true); } else if (d === 125) { depth--; if (c === 123 && depth === 0) break; } else if (d === 34 && c === 34 && depth === 0) break;
        }
        parts.push(s.slice(i + 1, j)); size += j - i - 1;
        i = j + 1;
      } else if (c >= 48 && c <= 57) {
        let j = i + 1;
        while (j < n && s.charCodeAt(j) >= 48 && s.charCodeAt(j) <= 57) j++;
        parts.push(s.slice(i, j)); size += j - i;
        i = j;
      } else {
        let j = i;
        while (j < n && isName(s.charCodeAt(j))) j++;
        if (j === i) throw new Bad('a value was expected', i);
        const name = s.slice(i, j), low = name.toLowerCase();
        const v = r.macros.get(low);
        if (v === undefined) { parts.push(name); undef.push(name); size += name.length; } else { parts.push(v); size += v.length; }
        i = j;
      }
      i = this.ws(i);
      if (i < n && s.charCodeAt(i) === 35) { i++; continue; } // #
      // the characters of this value, before they are put together (an abbreviation of abbreviations)
      r.t.add('chars', size);
      return [parts.length === 1 ? parts[0] : parts.join(''), undef, i];
    }
  }
  name(i) { const s = this.s; let j = i; while (j < this.n && isName(s.charCodeAt(j))) j++; return j; }
  string(i, close, start, line) {
    const r = this.r, s = this.s, n = this.n;
    i = this.ws(i);
    const j = this.name(i);
    if (j === i) throw new Bad('a name was expected', i);
    const name = s.slice(i, j).toLowerCase();
    this.key = '@string ' + name;
    i = this.ws(j);
    if (i >= n || s.charCodeAt(i) !== 61) throw new Bad('"=" was expected', i);
    const [v, undef, k] = this.value(i + 1, start);
    for (const u of undef) { r.counts.undefined++; r.problem(this.f, line, '@string ' + name, 'undefined', u); }
    i = this.ws(k);
    if (i < n && s.charCodeAt(i) === 44) i = this.ws(i + 1);
    if (i >= n || s.charCodeAt(i) !== close) throw new Bad(`"${String.fromCharCode(close)}" was expected`, i);
    r.macros.set(name, v);
    r.counts.strings++;
    return i + 1;
  }
  entry(i, close, start, type, line) {
    const r = this.r, s = this.s, n = this.n;
    i = this.ws(i);
    let j = i;
    while (j < n) { const c = s.charCodeAt(j); if ((c < 128 && KEY_STOP[c]) || c === close) break; j++; }
    const key = s.slice(i, j);
    this.key = key;
    j = this.ws(j);
    if (!key || (j < n && s.charCodeAt(j) === 61)) throw new Bad('no citation key', j);
    const fields = new Map(), later = [];
    if (j < n && s.charCodeAt(j) === close) i = j + 1;
    else {
      if (j >= n || s.charCodeAt(j) !== 44) throw new Bad('"," was expected after the key', j);
      i = j + 1;
      for (;;) {
        i = this.ws(i);
        if (i < n && s.charCodeAt(i) === close) { i++; break; }
        const e = this.name(i);
        if (e === i) throw new Bad('a field name was expected', i);
        const fname = s.slice(i, e).toLowerCase();
        i = this.ws(e);
        if (i >= n || s.charCodeAt(i) !== 61) throw new Bad('"=" was expected', i);
        const [v, undef, k] = this.value(i + 1, start);
        for (const u of undef) later.push(['undefined', u]);
        if (fields.has(fname)) later.push(['repeated', fname]); else fields.set(fname, v);
        i = this.ws(k);
        if (i < n && s.charCodeAt(i) === 44) { i++; continue; }
        if (i < n && s.charCodeAt(i) === close) { i++; break; }
        throw new Bad(`"," or "${String.fromCharCode(close)}" was expected`, i);
      }
    }
    r.t.add('entries', 1);
    for (const [kind, d] of later) { r.counts[kind]++; r.problem(this.f, line, key, kind, d); }
    for (const k of fields.keys()) if (!r.fieldNames.has(k)) { if (r.fieldNames.size >= r.L.fields) throw new BibError('fields', { limit: r.L.fields }); r.fieldNames.add(k); }
    r.entries.push({ file: this.f, line, key, type, fields });
    r.counts.entries++;
    return i;
  }
}

// ---------- after the last file: keys, crossrefs, columns ----------
// The result: { files, entries, problems (sorted by line, the first LIMITS.listed found), counts, fields: [field names in column
// order], merged: per entry [Map of its fields with what crossref adds, the names added] }
function finish(r) {
  const E = r.entries, first = new Map();
  for (const e of E) {
    const k = e.key.toLowerCase(), f0 = first.get(k);
    if (f0) { r.counts.duplicates++; r.problem(e.file, e.line, e.key, 'duplicate', f0.file === e.file ? `line ${f0.line}` : `${r.files[f0.file].name} line ${f0.line}`); } else first.set(k, e);
  }
  // each entry's parent: an entry, 'missing', or null (no crossref)
  const parent = new Array(E.length), index = new Map(E.map((e, i) => [e, i]));
  for (let i = 0; i < E.length; i++) {
    const ref = E[i].fields.get('crossref');
    if (ref === undefined) { parent[i] = -1; continue; }
    const p = first.get(trimWs(ref).toLowerCase());
    parent[i] = p ? index.get(p) : -2;
  }
  // entries on a ring of crossrefs: follow each chain once (state 1 while on the walk, 2 when known); a walk that meets
  // its own state 1 closes a ring at that entry
  const state = new Uint8Array(E.length), ring = new Uint8Array(E.length);
  for (let i = 0; i < E.length; i++) {
    if (state[i]) continue;
    const path = [];
    let k = i;
    while (k >= 0 && state[k] === 0) { state[k] = 1; path.push(k); k = parent[k]; }
    if (k >= 0 && state[k] === 1) for (let q = path.length - 1; q >= 0; q--) { ring[path[q]] = 1; if (path[q] === k) break; }
    for (const q of path) state[q] = 2;
  }
  // the fields of each entry with what it takes from its parent: parents first, by an explicit stack (a chain of
  // 400,000 crossrefs is no deeper than one)
  const merged = new Array(E.length);
  for (let i = 0; i < E.length; i++) {
    if (merged[i]) continue;
    const stack = [i];
    while (stack.length) {
      const k = stack[stack.length - 1], e = E[k], p = parent[k];
      if (p === -1 || p === -2 || ring[k]) {
        if (p === -2) { r.counts.missing++; r.problem(e.file, e.line, e.key, 'missing', trimWs(e.fields.get('crossref'))); }
        if (ring[k]) { r.counts.loops++; r.problem(e.file, e.line, e.key, 'loop', trimWs(e.fields.get('crossref'))); }
        merged[k] = [e.fields, []]; stack.pop(); continue;
      }
      if (!merged[p]) { stack.push(p); continue; }
      const [pf] = merged[p], took = [], to = titleTo(E[p].type, e.type);
      let m = e.fields;
      // the fields of the same name first; then, for the pairs of types of TITLE_TO, the title fields to booktitle …
      for (const [name, v] of pf) if (name !== 'crossref' && !(to && TITLE_FIELDS.has(name)) && !e.fields.has(name)) { if (m === e.fields) m = new Map(e.fields); m.set(name, v); took.push(name); }
      if (to) for (const [from, target] of TITLE_MAP) { const v = pf.get(from); if (v !== undefined && !m.has(target)) { if (m === e.fields) m = new Map(e.fields); m.set(target, v); took.push(`${target} (from ${from})`); } }
      if (took.length) { r.counts.inherited++; r.counts.inheritedFields += took.length; }
      merged[k] = [m, took]; stack.pop();
    }
  }
  // the year written in an entry (not one taken from its crossref): only digits
  for (const e of E) {
    const y = e.fields.get('year');
    if (y === undefined) continue;
    const t = cellOf('year', y, null);
    if (!/^[0-9]+$/.test(t)) { r.counts.years++; r.problem(e.file, e.line, e.key, 'year', t); }
  }
  // the columns: the fields in use (with what crossref adds), the usual ones first, the others as they first appear
  const seen = new Map();
  for (const [m] of merged) for (const name of m.keys()) if (!seen.has(name)) seen.set(name, seen.size);
  const fields = [...FIRST.filter((x) => seen.has(x)), ...[...seen.keys()].filter((x) => !FIRST_SET.has(x))];
  const order = (p) => p[0] * 1e10 + p[1] * 10 + KINDS.indexOf(p[3]);
  r.problems.sort((a, b) => order(a) - order(b) || (a[4] < b[4] ? -1 : a[4] > b[4] ? 1 : 0));
  return { files: r.files, entries: E, problems: r.problems, counts: r.counts, fields, merged, inheritedAny: merged.some((x) => x[1].length > 0) };
}
// crossref between these types (the parent's, the entry's): the biblatex manual (3.23), appendix B "Default Inheritance
// Setup", the rows whose targets are booktitle, booksubtitle and booktitleaddon; conference is the manual's alias of
// inproceedings (section 2.1.2). research/bibtex-to-csv/SOURCES.md
export const TITLE_TO = { book: ['inbook', 'bookinbook', 'suppbook'], collection: ['incollection', 'inreference', 'suppcollection'], reference: ['incollection', 'inreference', 'suppcollection'], proceedings: ['inproceedings', 'conference'] };
const TITLE_PAIRS = new Set(Object.entries(TITLE_TO).flatMap(([a, bs]) => bs.map((b) => a + ' ' + b)));
const titleTo = (parent, child) => TITLE_PAIRS.has(parent + ' ' + child);
const TITLE_MAP = [['title', 'booktitle'], ['subtitle', 'booksubtitle'], ['titleaddon', 'booktitleaddon']];
// the parent's fields that such a pair does not copy under their own name
const TITLE_FIELDS = new Set(['title', 'subtitle', 'titleaddon', 'shorttitle', 'sorttitle', 'indextitle', 'indexsorttitle']);
const trimWs = (s) => { let a = 0, b = s.length; while (a < b && isWs(s.charCodeAt(a))) a++; while (b > a && isWs(s.charCodeAt(b - 1))) b--; return s.slice(a, b); };
export { trimWs };

// the usual fields, first in this order when a file has them
export const FIRST = ['author', 'editor', 'title', 'year', 'month', 'journal', 'booktitle', 'volume', 'number', 'pages', 'publisher',
  'address', 'edition', 'series', 'chapter', 'school', 'institution', 'organization', 'howpublished', 'doi', 'url',
  'isbn', 'issn', 'note', 'abstract', 'keywords'];
const FIRST_SET = new Set(FIRST);
// (Maps: a field's name is the file's text, and a name such as constructor or __proto__ must not find a property of
// every object)
export const NAME_HEAD = new Map([['author', 'Authors'], ['editor', 'Editors']]);
const SPECIAL = new Map([['doi', 'DOI'], ['url', 'URL'], ['isbn', 'ISBN'], ['issn', 'ISSN']]);
// headers the table gives itself: a field whose header would be one of these gets " (field)" after it (counted)
export const OWN_HEADS = ['Citation key', 'Entry type', 'Source file', 'Authors', 'Editors', 'Author', 'Author #', 'Inherited from crossref', 'Line'];
const OWN = new Set(OWN_HEADS);

// The columns of a table: { head: [header], take: [what each column holds] }. take: '#key' | '#type' | '#file' | '#line'
// | '#inherited' | '#n' (the author's number) | '#one' (one author) | a field name ("#" is in no field name: a field
// named key, type, file or line is a field like any other).
export function columns(res, { perAuthor = false } = {}) {
  const many = res.files.length > 1;
  const head = ['Citation key', 'Entry type'], take = ['#key', '#type'];
  if (many) { head.push('Source file'); take.push('#file'); }
  let renamed = 0;
  for (const f of res.fields) {
    if (perAuthor && f === 'author') { head.push('Author #', 'Author'); take.push('#n', '#one'); continue; }
    let h = NAME_HEAD.get(f) || SPECIAL.get(f) || f.charAt(0).toUpperCase() + f.slice(1);
    if (!NAME_HEAD.has(f) && OWN.has(h)) { h += ' (field)'; renamed++; }
    head.push(h); take.push(f);
  }
  if (res.inheritedAny) { head.push('Inherited from crossref'); take.push('#inherited'); }
  head.push('Line'); take.push('#line');
  return { head, take, renamed };
}

// The cells of an entry, each made once (src/bib-tex.js), with the cuts at CELL counted: { cells: Map(field -> text),
// names: [authors], cut }. counts: the reader's counts (math and commands are added; null in a second pass).
export function cellsOf(res, k, counts) {
  const [m] = res.merged[k], cells = new Map();
  let names = [];
  for (const [f, raw] of m) {
    if (f === 'author') { names = namesOf(raw, counts); cells.set(f, names.join('; ')); } else cells.set(f, cellOf(f, raw, counts));
  }
  return { cells, names };
}
// a cell's text cut to what an Excel cell holds (a pair of UTF-16 halves is not split)
export function fit(v) {
  if (v.length <= CELL) return v;
  let n = CELL;
  const c = v.charCodeAt(n - 1);
  if (c >= 0xd800 && c <= 0xdbff) n--;
  return v.slice(0, n);
}
// "others" as the last name of an author list (BibTeX's way of writing "et al."): not a person, so no row of its own
export const isOthers = (name) => name.toLowerCase() === 'others';
export const people = (names) => (names.length && isOthers(names[names.length - 1]) ? names.slice(0, -1) : names);
// The rows of entry k for those columns (each cell fitted to CELL): one row, or one per author with perAuthor (not
// for an "others" at the end of the list).
export function rowsOf(res, k, cols, made) {
  const e = res.entries[k], [, took] = res.merged[k], { cells, names } = made;
  const base = cols.take.map((t) => {
    if (t === '#key') return e.key;
    if (t === '#type') return e.type;
    if (t === '#file') return res.files[e.file].name;
    if (t === '#line') return e.line;
    if (t === '#inherited') return took.join(', ');
    if (t === '#n' || t === '#one') return '';
    const v = cells.get(t);
    return v === undefined ? '' : v;
  });
  const n = cols.take.indexOf('#n'), who = n < 0 ? names : people(names);
  if (n < 0 || !who.length) return [base.map(cut)];
  return who.map((a, i) => { const row = base.slice(); row[n] = i + 1; row[n + 1] = a; return row.map(cut); });
}
const cut = (v) => (typeof v === 'string' ? fit(v) : v);
export { AS_WRITTEN };
