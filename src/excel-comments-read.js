// Export Excel Comments: the notes and threaded comments of an .xlsx, .xlsm, .xltx or .xltm workbook, with the value of
// the cell each one is on. No DOM: the worker (src/excel-comments-worker.js) and the Node tests both use it.
//
// What is read, and from where:
//   notes (the older kind)   ECMA-376 Part 1, 18.7: one comments part per sheet, found through the sheet's relationship
//                            whose type ends in /comments; <authors>, then <commentList> of <comment ref authorId>,
//                            each with <text> holding <t> or runs <r><t> (phonetic runs rPh left out). A note has no date.
//   threaded comments        [MS-XLSX] 2.3.7 and CT_ThreadedComment: one threadedComments part per sheet, found through
//                            the relationship whose type ends in /threadedComment; <threadedComment ref dT personId id
//                            parentId done> with <text>. Names from the persons part the workbook part points at
//                            (relationship type ending in /person): <person displayName id>.
//   placeholder notes        Excel writes each threaded comment a second time as a note, for older versions to show.
//                            In a workbook saved by Excel (a public test file, research/export-excel-comments/SOURCES.md)
//                            that note's xr:uid is the thread's id and its author is tc={the thread's id}; such a note is
//                            left out (counted) only when one of those two matches a thread on the same sheet. A note
//                            whose text merely starts like one is kept, and its row says so.
//   the "Name:" line         Excel starts a note's text with its author's name and a colon on a line of its own (17 of
//                            17 notes in three public workbooks saved by Excel). That line is taken off only when it is
//                            exactly the stored author followed by a colon and a line break; the author is never guessed
//                            from the text.
//   cell values              read with the sheet-read engine (src/sheet-read), as Excel shows them, up to the last row
//                            that has a comment.
// Nothing is guessed: a note without an author has an empty Author, a thread without dT has no date, a dT without a time
// zone is read as UTC (the specification says dT is "the UTC time").
import { ReadError, byteSource, openZip, entryBytes } from './sheet-read/zip.js';
import { parseXml, unescapeX, XML_LIMITS } from './sheet-read/xml.js';
import { open as openBook, rows as bookRows } from './sheet-read/index.js';

// the limits (research/export-excel-comments/limits.csv) live in a module of their own, so the page reads them without this file
import { LIMITS } from './excel-comments-limits.js';
export { LIMITS };
export const CELL = 32767; // characters in an Excel cell

// what is counted while reading (all of it said on the page: src/tools/export-excel-comments.js)
export const newCounts = () => ({ notes: 0, threads: 0, replies: 0, resolved: 0, placeholder: 0, placeholderAlone: 0, strippedAuthor: 0, richText: 0, noAuthor: 0, unknownPerson: 0, noDate: 0, dateUnread: 0, orphan: 0, loop: 0, duplicateId: 0, badRef: 0, replyDone: 0, hiddenSheets: 0, otherSheets: 0, missingParts: 0, valuesNotRead: 0 });

const REL_END = (t) => (t || '').replace(/^.*\//, '');
function partPath(base, target) {
  if (!target) return null;
  target = target.replace(/\\/g, '/');
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return null; // an absolute URI: outside the package
  const parts = target[0] === '/' ? target.slice(1).split('/') : base.split('/').slice(0, -1).concat(target.split('/'));
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
const relsOf = (part) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
// an attribute by its local name, whatever its prefix (xr:uid, r:id)
const attr = (a, name) => { if (a[name] !== undefined) return a[name]; for (const k in a) { const i = k.indexOf(':'); if (i > 0 && k.slice(i + 1) === name) return a[k]; } return undefined; };

export function cellRef(ref) {
  const m = /^\$?([A-Za-z]{1,3})\$?([0-9]{1,7})$/.exec(ref || '');
  if (!m) return null;
  let c = 0;
  for (const ch of m[1].toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64;
  const r = Number(m[2]);
  if (r < 1 || r > 1048576 || c > 16384) return null;
  return { r, c };
}

// dT: an xsd:dateTime. -> { serial (Excel's 1900 date system, UTC), text 'yyyy-mm-dd hh:mm:ss' (UTC) } or null
export function utcOf(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.exec(String(s || '').trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = [1, 2, 3, 4, 5].map((k) => Number(m[k]));
  const sec = m[6] ? Number(m[6]) : 0, frac = m[7] ? Number(m[7]) : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 24 || mi > 59 || sec > 60 || (h === 24 && (mi || sec || frac))) return null;
  let ms = Date.UTC(y, mo - 1, d, h, mi, sec) + Math.round(frac * 1000);
  if (new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d) return null; // 2026-02-30
  if (m[8] && m[8] !== 'Z') { const sign = m[8][0] === '-' ? -1 : 1; ms -= sign * (Number(m[8].slice(1, 3)) * 60 + Number(m[8].slice(4, 6))) * 60000; }
  const t = new Date(ms);
  if (Number.isNaN(t.getTime()) || t.getUTCFullYear() < 1900 || t.getUTCFullYear() > 9999) return null;
  const serial = ms / 86400000 + 25569; // 1970-01-01 = 25569 (after Excel's 1900-02-29)
  const p = (n, k = 2) => String(n).padStart(k, '0');
  const whole = new Date(Math.floor(ms / 1000) * 1000);
  return { serial, text: `${whole.getUTCFullYear()}-${p(whole.getUTCMonth() + 1)}-${p(whole.getUTCDate())} ${p(whole.getUTCHours())}:${p(whole.getUTCMinutes())}:${p(whole.getUTCSeconds())}` };
}

// a limit's refusal as '<which>:<value>' for the page's sentence: this reader's own (items, part: a part read whole here
// or by the workbook reader, both 64 MiB), the ZIP's entries, or 'reader:<words>' for a limit of the workbook reader or
// of the XML reader (sheets, shared strings, nesting)
function bigDetail(why, L) {
  why = String(why || '');
  if (/^items:\d+$/.test(why)) return why;
  const p = /expands to \d+ bytes \(limit (\d+)\)/.exec(why);
  if (p) return `part:${p[1]}`;
  const e = /more than (\d+) entries/.exec(why);
  if (e) return `entries:${e[1]}`;
  // the XML reader's own limits (src/sheet-read/xml.js XML_LIMITS), each with its value
  if (/^XML: nested too deep/.test(why)) return `depth:${XML_LIMITS.depth}`;
  if (/^XML: (text|comment|CDATA) too long/.test(why)) return `xmltext:${XML_LIMITS.text}`;
  return `reader:${why.slice(0, 160)}`;
}

class Pkg {
  constructor(src, zip) { this.src = src; this.zip = zip; }
  has(path) { return !!path && this.zip.entries.has(path.toLowerCase()); }
  entry(path) { return path ? this.zip.entries.get(path.toLowerCase()) : undefined; }
  async bytes(path, limit) { const e = this.entry(path); return e ? entryBytes(this.src, e, limit) : null; }
  async rels(part) {
    const b = await this.bytes(relsOf(part), LIMITS.part);
    const out = [];
    if (!b) return out;
    parseXml(b, { open: (n, a) => { if (n === 'Relationship') out.push({ id: a.Id, type: REL_END(a.Type), external: a.TargetMode === 'External', path: a.TargetMode === 'External' ? null : partPath(part, a.Target) }); }, close() {}, text() {} });
    return out;
  }
}

// a part's text runs: plain text from <t> elements under the element being read (rPh skipped); `runs` says whether it
// had formatted runs (<r> with <rPr>)
function textCollector() {
  const parts = [];
  let inT = 0, skip = 0, runs = false, size = 0;
  return {
    open(n) { if (n === 'rPh') skip++; else if (n === 't' && !skip) inT++; else if (n === 'rPr') runs = true; },
    close(n) { if (n === 'rPh') skip--; else if (n === 't' && inT) inT--; },
    text(t) { if (inT && !skip) { parts.push(t); size += t.length; if (parts.length >= 4096) { const j = parts.join(''); parts.length = 0; parts.push(j); } } },
    get value() { return unescapeX(parts.join('')); },
    get runs() { return runs; },
    get size() { return size; },
  };
}

function readNotes(bytes, sheet, counter) {
  const authors = [], list = [];
  let inAuthor = false, author = '', cur = null, tc = null;
  parseXml(bytes, {
    open(n, a) {
      if (n === 'author' && !cur) { inAuthor = true; author = ''; }
      else if (n === 'comment') { counter(); cur = { ref: a.ref || '', authorId: a.authorId, uid: attr(a, 'uid') || '', order: list.length }; tc = null; }
      else if (cur && n === 'text' && !tc) tc = textCollector();
      else if (tc) tc.open(n);
    },
    close(n) {
      if (n === 'author' && inAuthor) { inAuthor = false; authors.push(unescapeX(author)); }
      else if (n === 'comment' && cur) { cur.text = tc ? tc.value : ''; cur.runs = tc ? tc.runs : false; list.push(cur); cur = null; tc = null; }
      else if (tc && n === 'text' && cur) { /* text ends; the collector is read at </comment> */ }
      else if (tc) tc.close(n);
    },
    text(t) { if (inAuthor) author += t; else if (tc) tc.text(t); },
  });
  return { authors, list: list.map((x) => ({ ...x, sheet })) };
}

function readThreads(bytes, sheet, counter) {
  const list = [];
  let cur = null, tc = null, depth = 0, textDepth = -1;
  parseXml(bytes, {
    open(n, a) {
      depth++;
      if (n === 'threadedComment') { counter(); cur = { ref: a.ref || '', dT: a.dT, personId: a.personId || '', id: (a.id || '').toUpperCase(), parentId: (a.parentId || '').toUpperCase(), done: a.done === '1' || a.done === 'true', order: list.length, sheet }; tc = null; }
      else if (cur && n === 'text' && !tc && textDepth < 0) { tc = textCollector(); textDepth = depth; tc.open('t'); }
      else if (tc && textDepth >= 0) tc.open(n);
    },
    close(n) {
      if (n === 'threadedComment' && cur) { cur.text = tc ? tc.value : ''; list.push(cur); cur = null; tc = null; textDepth = -1; }
      else if (tc && textDepth === depth && n === 'text') { tc.close('t'); textDepth = -2; }
      else if (tc && textDepth >= 0) tc.close(n);
      depth--;
    },
    text(t) { if (tc && textDepth >= 0) tc.text(t); },
  });
  return list;
}

function readPersons(bytes, into) {
  parseXml(bytes, { open: (n, a) => { if (n === 'person' && a.id) { const k = a.id.toUpperCase(); if (!into.has(k)) into.set(k, a.displayName || ''); } }, close() {}, text() {} });
}

// The reader. input: bytes or a Blob (File). opts: { values: read the cells' values (default true), onProgress, limits }
// -> { format, sheets: [{ name, state, kind, notes, threads, replies, resolved, valuesError }], items, counts, authors }
//    or { error: code, detail }
// items, in table order: { no, sheet (index), ref, kind: 'note'|'comment'|'reply', author, dateRaw, date: { serial,
//   text } | null, text, resolved, done, parent (no) | null, depth, value, flags: [codes] }
export async function readComments(input, opts = {}) {
  const L = { ...LIMITS, ...(opts.limits || {}) };
  const tell = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  try {
    const size = typeof input?.size === 'number' ? input.size : input?.byteLength ?? input?.length ?? 0;
    if (size > L.file) return { error: 'too-big', detail: `file:${L.file}` }; // before a byte is read
    // a compound file: a workbook protected with a password, or an .xls (or another Office file); its cells are not read
    const head = await byteSource(input).read(0, 8);
    if (head.length === 8 && [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((v, i) => head[i] === v)) {
      const r = await openBook(input);
      return r.error === 'encrypted' || r.error === 'not-a-spreadsheet' ? { error: r.error, detail: r.detail } : { error: 'xls', detail: '' };
    }
    const book = await openBook(input);
    if (book.error) return book.error === 'too-big' ? { error: 'too-big', detail: bigDetail(book.detail, L) } : { error: book.error, detail: book.detail };
    const src = byteSource(input), zip = await openZip(src), pkg = new Pkg(src, zip);
    const counts = newCounts();
    // the workbook part and its sheets, in the order the workbook lists them (as sheet-read does)
    const root = await pkg.rels('');
    const main = root.find((r) => r.type === 'officeDocument' && r.path);
    const wbPath = main ? main.path : 'xl/workbook.xml';
    const wbRels = await pkg.rels(wbPath);
    const byId = new Map(wbRels.map((r) => [r.id, r]));
    const sheets = [];
    parseXml(await pkg.bytes(wbPath, L.part), { open: (n, a) => { if (n === 'sheet') { const rel = byId.get(attr(a, 'id')); sheets.push({ path: rel && rel.path, type: rel ? rel.type : '' }); } }, close() {}, text() {} });
    if (sheets.length !== book.sheets.length) throw new ReadError('damaged', 'the sheets of the workbook part');
    // persons (names of the people who wrote threaded comments)
    const persons = new Map();
    // each sheet's comment parts
    const plan = [];
    let declared = 0;
    for (let i = 0; i < sheets.length; i++) {
      const s = sheets[i], info = book.sheets[i];
      const out = { name: info.name, state: info.state, kind: info.kind, notes: 0, threads: 0, replies: 0, resolved: 0, valuesError: null, parts: [] };
      plan.push(out);
      if (!s.path || !pkg.has(s.path)) continue;
      const rels = await pkg.rels(s.path);
      for (const r of rels) {
        if (r.type !== 'comments' && r.type !== 'threadedComment') continue;
        if (!r.path || !pkg.has(r.path)) { counts.missingParts++; continue; }
        out.parts.push({ type: r.type, path: r.path });
        declared += pkg.entry(r.path).usize;
      }
      if (out.parts.length && info.kind !== 'worksheet') counts.otherSheets++;
    }
    const personParts = wbRels.filter((r) => r.type === 'person' && r.path);
    for (const r of personParts) if (pkg.has(r.path)) declared += pkg.entry(r.path).usize;
    // all of them together, from the sizes the ZIP states, before any is unpacked
    if (declared > L.parts) return { error: 'too-big', detail: `parts:${L.parts}` };
    for (const r of personParts) { const b = await pkg.bytes(r.path, L.part); if (b) readPersons(b, persons); }
    let items = 0, at = 0;
    // (a count every 5,000 while one part is read: a sheet's part can hold all of them)
    const counter = () => { if (++items > L.items) throw new ReadError('too-big', `items:${L.items}`); if (items % 5000 === 0) tell({ what: 'parts', sheet: at, sheets: plan.length, items }); };
    const notes = [], threads = [], authorsOf = new Map();
    for (let i = 0; i < plan.length; i++) {
      const sh = plan[i];
      at = i + 1;
      if (sh.kind !== 'worksheet') continue; // a chart or dialog sheet with a comments part: counted above, not read
      for (const p of sh.parts) {
        const b = await pkg.bytes(p.path, L.part);
        if (p.type === 'comments') { const r = readNotes(b, i, counter); authorsOf.set(p.path, r.authors); for (const x of r.list) { x.authors = r.authors; notes.push(x); } }
        else for (const x of readThreads(b, i, counter)) threads.push(x); // (not push(...list): 133,000 arguments overflowed the stack, 2026-12-13)
        tell({ what: 'parts', sheet: i + 1, sheets: plan.length, items });
      }
      tell({ what: 'parts', sheet: i + 1, sheets: plan.length, items });
    }

    // ---------- threaded comments: people, parents, depth, resolved ----------
    // ids within one sheet's part: a reply's parent is on its own sheet (a thread sits on one cell), so the same id on
    // another sheet is neither a duplicate nor a parent (a reply naming a comment of another sheet has no parent here)
    const at2 = (t) => `${t.sheet}|${t.id}`, firstById = new Map(), seen = new Map();
    for (const t of threads) { const k = at2(t); seen.set(k, (seen.get(k) || 0) + 1); if (t.id && !firstById.has(k)) firstById.set(k, t); }
    const tops = new Map(); // sheet -> Set of top-level thread ids
    for (const t of threads) {
      t.flags = [];
      if (t.id && seen.get(at2(t)) > 1) { t.flags.push('duplicate-id'); counts.duplicateId++; }
      t.parent = t.parentId ? firstById.get(`${t.sheet}|${t.parentId}`) || null : null;
      if (t.parent === t) { t.parent = null; t.flags.push('reply-loop'); counts.loop++; } // answers itself: a loop of one
      else if (t.parentId && !t.parent) { t.flags.push('parent-missing'); counts.orphan++; }
      if (!t.parentId && t.id) { if (!tops.has(t.sheet)) tops.set(t.sheet, new Set()); tops.get(t.sheet).add(t.id); }
    }
    // depth: walking up from each comment in file order; the first comment met twice on one walk (a loop) loses its
    // parent and counts as a comment of its own (src/word-comments-read.js, the same rule)
    const depth = new Map();
    for (const c of threads) {
      for (;;) {
        const path = [], on = new Set();
        let r = c;
        while (r && !depth.has(r) && !on.has(r)) { on.add(r); path.push(r); r = r.parent; }
        if (r && on.has(r)) { r.parent = null; r.flags.push('reply-loop'); counts.loop++; continue; }
        for (let k = path.length - 1; k >= 0; k--) { const x = path[k]; if (x.parent) { depth.set(x, depth.get(x.parent) + 1); x.root = x.parent.root; } else { depth.set(x, 0); x.root = x; } }
        break;
      }
      c.depth = depth.get(c);
    }
    for (const t of threads) {
      t.kind = t.parent ? 'reply' : 'comment';
      t.resolved = t.done || t.root.done;
      if (t.done && t.parent && !t.root.done) { t.flags.push('reply-done'); counts.replyDone++; }
      if (t.personId) {
        const name = persons.get(t.personId.toUpperCase());
        if (name !== undefined) t.author = name;
        else { t.author = `(unknown person) ${t.personId.replace(/[{}]/g, '').slice(0, 8)}`; t.flags.push('unknown-person'); counts.unknownPerson++; }
      } else { t.author = ''; t.flags.push('no-author'); counts.noAuthor++; }
      t.dateRaw = t.dT === undefined ? '' : t.dT;
      t.date = t.dT === undefined ? null : utcOf(t.dT);
      if (t.dT === undefined) { t.flags.push('no-date'); counts.noDate++; } else if (!t.date) { t.flags.push('date-unread'); counts.dateUnread++; }
      if (t.kind === 'reply') counts.replies++; else counts.threads++;
      if (t.resolved) counts.resolved++;
    }

    // ---------- notes: placeholders, the "Name:" line, authors ----------
    const kept = [];
    for (const n of notes) {
      const ids = tops.get(n.sheet);
      const authorText = n.authors[Number(n.authorId)];
      const tc = /^tc=(\{[0-9A-Fa-f-]+\})$/.exec(authorText || '');
      if (ids && ((n.uid && ids.has(n.uid.toUpperCase())) || (tc && ids.has(tc[1].toUpperCase())))) { counts.placeholder++; continue; }
      n.flags = [];
      n.kind = 'note';
      n.author = authorText === undefined ? '' : authorText;
      if (!n.author) { n.flags.push('no-author'); counts.noAuthor++; }
      let text = n.text;
      if (n.author && text.startsWith(n.author + ':') && /^\r?\n|^\r/.test(text.slice(n.author.length + 1))) {
        text = text.slice(n.author.length + 1).replace(/^\r?\n|^\r/, '');
        counts.strippedAuthor++;
      }
      let end = text.length; // white space at the end taken off (a loop: a pattern anchored at the end tried every start)
      while (end > 0 && ' \t\r\n'.includes(text[end - 1])) end--;
      n.text = text.slice(0, end);
      if (/^\[Threaded comment\]/.test(n.text)) { n.flags.push('placeholder-alone'); counts.placeholderAlone++; }
      if (n.runs) counts.richText++;
      n.dateRaw = ''; n.date = null; n.resolved = false; n.done = false; n.parent = null; n.depth = 0;
      counts.notes++;
      kept.push(n);
    }

    // ---------- order and numbers ----------
    const all = [...threads, ...kept];
    for (const x of all) {
      const at = cellRef(x.ref);
      x.at = at;
      if (!at) { x.flags.push('bad-ref'); counts.badRef++; }
    }
    const key = (x) => {
      const head = x.kind === 'note' ? x : x.root;
      const at = head.at || { r: Infinity, c: Infinity };
      return [x.sheet, at.r, at.c, x.kind === 'note' ? 1 : 0, head.order, x.kind === 'note' ? 0 : x === x.root ? 0 : 1, x.order];
    };
    const keys = new Map(all.map((x) => [x, key(x)]));
    all.sort((a, b) => { const p = keys.get(a), q = keys.get(b); for (let k = 0; k < p.length; k++) if (p[k] !== q[k]) return p[k] < q[k] ? -1 : 1; return 0; });
    all.forEach((x, k) => { x.no = k + 1; });
    for (const x of all) {
      const sh = plan[x.sheet];
      if (x.kind === 'note') sh.notes++; else if (x.kind === 'reply') sh.replies++; else sh.threads++;
      if (x.resolved) sh.resolved++;
    }
    for (const sh of plan) if ((sh.notes || sh.threads || sh.replies) && sh.state !== 'visible') counts.hiddenSheets++;

    // ---------- the cells' values ----------
    const want = new Map(); // sheet -> Map(ref key 'r,c' -> [items]); max row
    for (const x of all) {
      x.value = '';
      if (!x.at) continue;
      if (!want.has(x.sheet)) want.set(x.sheet, { cells: new Map(), last: 0 });
      const w = want.get(x.sheet), k = x.at.r * 16385 + x.at.c;
      if (!w.cells.has(k)) w.cells.set(k, []);
      w.cells.get(k).push(x);
      if (x.at.r > w.last) w.last = x.at.r;
    }
    if (opts.values !== false) {
      let n = 0;
      for (const [i, w] of want) {
        n++;
        tell({ what: 'values', sheet: n, sheets: want.size, row: 0, last: w.last });
        const it = bookRows(book, i);
        let told = 0;
        for await (const row of it) {
          if (row.row > w.last) break;
          for (let c = 0; c < row.cells.length; c++) {
            const cell = row.cells[c];
            if (!cell) continue;
            const list = w.cells.get(row.row * 16385 + c + 1);
            if (!list) continue;
            const v = cell.w !== undefined ? cell.w : cell.t === 'b' ? (cell.v ? 'TRUE' : 'FALSE') : String(cell.v);
            for (const x of list) x.value = v;
          }
          if (row.row - told >= 2000) { told = row.row; tell({ what: 'values', sheet: n, sheets: want.size, row: row.row, last: w.last }); }
        }
        if (it.info.error) {
          plan[i].valuesError = it.info.error.error === 'too-big' ? 'too-big' : 'damaged';
          counts.valuesNotRead++;
          for (const list of w.cells.values()) for (const x of list) { x.value = ''; x.flags.push('value-not-read'); }
        }
        tell({ what: 'values', sheet: n, sheets: want.size, row: w.last, last: w.last });
      }
    }

    const items_ = all.map((x) => ({
      no: x.no, sheet: x.sheet, ref: x.ref, kind: x.kind, author: x.author, dateRaw: x.dateRaw, date: x.date, text: x.text,
      resolved: !!x.resolved, done: !!x.done, parent: x.parent ? x.parent.no : null, depth: x.depth, value: x.value, flags: x.flags,
    }));
    return {
      format: book.format,
      sheets: plan.map(({ parts, ...s }) => s),
      items: items_,
      counts,
      authors: [...new Set(items_.map((x) => x.author).filter(Boolean))].length,
    };
  } catch (err) {
    if (err instanceof ReadError) return err.code === 'too-big' ? { error: 'too-big', detail: bigDetail(err.why, L) } : { error: err.code, detail: err.why };
    if (err instanceof RangeError) return { error: 'memory', detail: String(err.message).slice(0, 200) };
    return { error: 'failed', detail: String(err && err.message || err).slice(0, 200) };
  }
}
