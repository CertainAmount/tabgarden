// What copied pages use of the things a PDF's pages share: the entries of their resource lists, and the layer settings.
// Used by copyPagesClean in src/pdf-pages.js. No browser APIs. L is the pdf-lib module (passed in).
//
// Written from PDF 32000-1:2008: 7.8.3 resource dictionaries, 7.3.5 names (#xx), 8.7.3 tiling patterns, 8.10 form XObjects,
// 8.11 optional content (layers), 9.6.5 Type 3 fonts, 11.6.5 soft masks, 12.5.5 appearance streams, Annex A operators.
//
// ---------- resource lists ----------
// The pages of a file may name their pictures, fonts and patterns in one common list (/Resources), and pdf-lib copies a
// page with its whole list: a file of one page then held the pictures of all the pages left out (2026-12-24: 5 pages, 5
// pictures, page 1 taken out: 451,505 of 451,898 bytes). Here the instructions of the pages that are kept are read, and
// for the time of the copy their lists hold only the names that are used.
//   - A picture that goes missing is worse than one too many. So a name goes only when it is certain that nothing drawn on
//     a kept page uses it: a stream without a list of its own, or whose list lacks a name it uses, is drawn with the names
//     of the streams around it (readers differ in how far out they look), so every list around it keeps that name, as in
//     src/long-page.js (2026-12-23: a form whose list lacked the form it draws came out empty). In a stream whose
//     instructions are not all understood, or that holds an inline image (whose end can only be guessed), each /name that
//     stands anywhere in its bytes counts as used, in every part of the list.
//   - A page with a stream that cannot be read at all (a filter pdf-lib does not have, damage, forms nested too deep) keeps
//     its lists whole, and so does every page that shares one of them; the lists of the other pages are still shortened. When
//     what stays belongs to a page left out too, the copy says the page's number (copied.unsure).
//   - Colour spaces are never taken out: pictures and shadings can name them too.
//   - A picture or font a kept page uses goes along whole, also the letters only other pages show.
// src/long-page.js has a reader of its own for the pieces of one page (it needs the place of every letter and keeps each
// instruction in memory). It is not used here: it imports src/pdf-pages.js, every page of the PDF tools would have to fetch
// it, and a page of 50 MB of drawing instructions would not fit in memory. tests/pdf-used.mjs compares the names the two find.
const PARTS = ['XObject', 'Font', 'Pattern', 'ExtGState', 'Shading', 'Properties'];
const MAX_VISITS = 100000, MAX_DEPTH = 40, MAX_NAMES = 100000, MAX_OPEN = 1000;
// Lookups of a name in a list, for one page and for all pages of a file: forms that draw each other can be gone through in
// more ways than there is time for. A page past it is unsure.
const MAX_STEPS = 2000000, MAX_ALL_STEPS = 100000000;
// Entries of the layer settings read for one new file; past it the settings are said to be lost
const MAX_ENTRIES = 1000000;

const WS = new Uint8Array(256), DELIM = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;
const latin = (b, s, e) => { let t = ''; for (let i = s; i < e; i++) t += String.fromCharCode(b[i]); return t; };
const unhex = (s) => (s.includes('#') ? s.replace(/#([0-9a-fA-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))) : s);
const code = (s) => { let v = 0; for (let i = 0; i < s.length; i++) v = v * 256 + s.charCodeAt(i); return v; };
// the operators of Annex A: 0 takes no name; else what its name is
const OPS = new Map("b B b* B* BT BX c cm d d0 d1 EMC ET EX f F f* G g h i j J K k l m M n q Q re RG rg s S sc SC T* Tc Td TD Tj TJ TL Tm Tr Ts Tw Tz v w W W* y ' \"".split(' ').map((o) => [code(o), 0]));
for (const [o, v] of [['Do', 'XObject'], ['gs', 'ExtGState'], ['sh', 'Shading'], ['Tf', 'Font'], ['scn', 'Pattern'], ['SCN', 'Pattern'], ['BDC', 'Properties'], ['DP', 'Properties'], ['cs', 'plain'], ['CS', 'plain'], ['ri', 'plain'], ['BMC', 'plain'], ['MP', 'plain']]) OPS.set(code(o), v);
const WORDS = new Set(['true', 'false', 'null'].map(code));

// every /name in the bytes, wherever it stands, as written and with its #xx read; null: too many to be names
function anyNames(b) {
  const out = new Set();
  for (let i = 0; i < b.length; i++) {
    if (b[i] !== 47) continue;
    let j = i + 1; while (j < b.length && !WS[b[j]] && !DELIM[b[j]]) j++;
    const s = latin(b, i + 1, j);
    out.add(s); out.add(unhex(s));
    if (out.size > MAX_NAMES) return null;
    i = j - 1;
  }
  return out;
}
// The names that instructions use, by part of a resource list: { XObject: Set, Font: Set, …, all: false }. all: true when the
// instructions were not fully understood (each part is then the same Set, of every name in the bytes); null: not to be used
export function namesIn(b) {
  const sets = Object.fromEntries(PARTS.map((p) => [p, new Set()]));
  const loose = () => { const all = anyNames(b); return all && { ...Object.fromEntries(PARTS.map((p) => [p, all])), all: true }; };
  const n = b.length;
  // kinds of the last operand: 1 name, 2 anything else; ns-ne: the last name
  let i = 0, count = 0, names = 0, last = 0, ns = 0, ne = 0;
  const string = (j) => { let lvl = 1; j++; while (j < n && lvl) { const x = b[j++]; if (x === 92) j++; else if (x === 40) lvl++; else if (x === 41) lvl--; } return lvl ? -1 : j; };
  const hex = (j) => { while (j < n && b[j] !== 62) j++; return j < n ? j + 1 : -1; };
  // an array or a dictionary as one operand; -1: it does not end, is nested past any sense, or an array holds a name (none
  // in Annex A does)
  const nested = (j) => {
    const open = [];
    let dicts = 0; // how many of the open ones are dictionaries
    while (j < n) {
      if (open.length > MAX_OPEN) return -1;
      const c = b[j];
      if (WS[c]) j++;
      else if (c === 37) { while (j < n && b[j] !== 10 && b[j] !== 13) j++; }
      else if (c === 40) { j = string(j); if (j < 0) return -1; }
      else if (c === 60 && b[j + 1] === 60) { open.push(60); dicts++; j += 2; }
      else if (c === 62 && b[j + 1] === 62) { if (open.pop() !== 60) return -1; dicts--; j += 2; if (!open.length) return j; }
      else if (c === 60) { j = hex(j); if (j < 0) return -1; }
      else if (c === 91) { open.push(91); j++; }
      else if (c === 93) { if (open.pop() !== 91) return -1; j++; if (!open.length) return j; }
      else if (c === 47) { if (!dicts) return -1; j++; }
      else j++;
    }
    return -1;
  };
  while (i < n) {
    const c = b[i];
    if (WS[c]) { i++; continue; }
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; }
    if (c === 47) { let j = i + 1; while (j < n && !WS[b[j]] && !DELIM[b[j]]) j++; ns = i + 1; ne = j; count++; names++; last = 1; i = j; continue; }
    if (c === 40 || c === 60 || c === 91) {
      i = c === 40 ? string(i) : c === 60 && b[i + 1] !== 60 ? hex(i) : nested(i);
      if (i < 0) return loose();
      count++; last = 2; continue;
    }
    if (DELIM[c]) return loose(); // a stray ) ] > { }
    let j = i; while (j < n && !WS[b[j]] && !DELIM[b[j]]) j++;
    if ((c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46) { count++; last = 2; i = j; continue; }
    let v = 0; if (j - i <= 5) for (let k = i; k < j; k++) v = v * 256 + b[k];
    i = j;
    if (WORDS.has(v)) { count++; last = 2; continue; }
    const kind = OPS.get(v);
    if (kind === undefined) return loose(); // an operator that is not one, or BI: an inline image
    if (names) {
      const fits = kind === 'plain' || kind === 'XObject' || kind === 'ExtGState' || kind === 'Shading' ? count === 1
        : kind === 'Font' ? count === 2 && names === 1 && last === 2
          : kind === 'Pattern' ? names === 1 && last === 1
            : kind === 'Properties' ? count === 2 && b[ns - 1] === 47 && (last === 1 ? names === 2 : names === 1) : false;
      if (!fits) return loose();
      if (kind !== 'plain' && !(kind === 'Properties' && last !== 1)) { const s = latin(b, ns, ne), set = sets[kind]; if (!set.has(s)) { set.add(s); set.add(unhex(s)); } }
    }
    count = names = last = 0;
  }
  return { ...sets, all: false };
}

// The reader of one document, kept with its list of pages (doc.getPages() gives the same array until a page is added or
// taken out): trimmer(L, src).marks(i) -> { marks, lists, holders } of page i, or null when the page is unsure
const readers = new WeakMap();
function reader(L, src) {
  const pages = src.getPages();
  if (!readers.has(pages)) readers.set(pages, makeReader(L, src, pages));
  return readers.get(pages);
}
function makeReader(L, src, pages) {
  const { PDFDict, PDFArray, PDFName, PDFRef, PDFStream, PDFRawStream, PDFNumber, PDFString, PDFHexString, decodePDFRawStream } = L;
  const N = (s) => PDFName.of(s), ctx = src.context;
  const PART = PARTS.map((p) => [p, N(p)]);
  const at = (v) => { for (let k = 0; v instanceof PDFRef && k < 10; k++) v = ctx.lookup(v); return v; };
  const dictOf = (v) => { const o = at(v); return o instanceof PDFDict ? o : o instanceof PDFStream ? o.dict : null; };
  const listOf = (d) => { const r = at(d.get(N('Resources'))); return r instanceof PDFDict ? r : null; };

  // the bytes of a stream, or an error: a filter pdf-lib lacks, a predictor (which it does not undo), data in another file
  const bytesOf = (s) => {
    if (!(s instanceof PDFRawStream)) { if (typeof s.getUnencodedContents === 'function') return s.getUnencodedContents(); throw new Error('stream'); }
    if (s.dict.has(N('F'))) throw new Error('data in another file');
    const p = at(s.dict.get(N('DecodeParms'))), each = p instanceof PDFArray ? p.asArray().map(at) : [p];
    for (const d of each) if (d instanceof PDFDict) { const v = at(d.get(N('Predictor'))); if (v instanceof PDFNumber && v.asNumber() > 1) throw new Error('predictor'); }
    return decodePDFRawStream(s).decode();
  };
  const namesOf = new WeakMap(); // stream (or a page's node, for its /Contents) -> namesIn(), null when it cannot be read
  const read = (key, get) => {
    if (!namesOf.has(key)) { let v = null; try { v = namesIn(get()); } catch { v = null; } namesOf.set(key, v); }
    return namesOf.get(key);
  };
  const contentsOf = (node) => { // (one stream that many pages have as their content is read once)
    const c = at(node.get(N('Contents')));
    return c instanceof PDFStream ? read(c, () => bytesOf(c)) : read(node, contents(node));
  };
  const contents = (node) => () => {
    const c = at(node.get(N('Contents'))), parts = c instanceof PDFArray ? c.asArray().map(at) : c === undefined ? [] : [c];
    const bytes = parts.filter((s) => s !== undefined && s !== L.PDFNull).map((s) => { if (!(s instanceof PDFStream)) throw new Error('contents'); return bytesOf(s); });
    const all = new Uint8Array(bytes.reduce((t, x) => t + x.length + 1, 0));
    let k = 0; for (const x of bytes) { all.set(x, k); k += x.length; all[k++] = 10; }
    return all;
  };

  // a part of a list -> { by: the texts its keys can be written as -> keys, size }
  const indexes = new WeakMap();
  const indexOf = (d) => {
    let ix = indexes.get(d);
    if (!ix) {
      const keys = d.keys(); indexes.set(d, ix = { by: new Map(), size: keys.length });
      for (const k of keys) { const s = k.decodeText(); for (const t of new Set([s, unhex(s), k.asString().slice(1)])) { if (!ix.by.has(t)) ix.by.set(t, []); ix.by.get(t).push(k); } }
    }
    return ix;
  };

  const known = new Map(); // page number -> what marks() gives
  let allSteps = 0;
  function marks(i) {
    if (known.has(i)) return known.get(i);
    const used = new Map(), lists = new Set(), holders = new Set(), roots = new Map(), seen = new Map();
    let visits = 0, steps = 0;
    const link = (list, up) => {
      if (!list || (up && up.list === list)) return up;
      const from = up ? up.kids : roots;
      if (!from.has(list)) { from.set(list, { list, up, kids: new Map() }); lists.add(list); }
      return from.get(list);
    };
    const mark = (d, k) => { let s = used.get(d); if (!s) used.set(d, s = new Set()); s.add(k); };
    // a name of a stream drawn with this chain of lists (its own first): kept in the first list that has it, and in each
    // one before that, where a reader could look
    const use = (part, key, names, chain, depth) => {
      for (const nm of names) for (let c = chain; c; c = c.up) {
        if (++steps > MAX_STEPS || ++allSteps > MAX_ALL_STEPS) throw new Error('too many ways through its forms');
        const d = at(c.list.get(key)), keys = d instanceof PDFDict ? indexOf(d).by.get(nm) : null;
        if (!keys) continue;
        let there = false;
        for (const k of keys) { mark(d, k); const v = at(d.get(k)); if (v !== undefined && v !== L.PDFNull) { there = true; follow(part, v, chain, depth); } }
        if (there) break;
      }
    };
    const useAll = (names, chain, depth) => { for (const [part, key] of PART) if (names[part].size) use(part, key, names[part], chain, depth); };
    const stream = (s, chain, depth) => {
      if (!(s instanceof PDFStream)) return;
      holders.add(s.dict);
      const c = link(listOf(s.dict), chain);
      let was = seen.get(s); if (!was) seen.set(s, was = new Set());
      if (was.has(c)) return;
      was.add(c);
      if (depth > MAX_DEPTH || ++visits > MAX_VISITS) throw new Error('too deep');
      const names = read(s, () => bytesOf(s));
      if (!names) throw new Error('unread');
      useAll(names, c, depth);
    };
    // what an entry of a list leads to that has instructions of its own
    const follow = (part, v, chain, depth) => {
      const d = dictOf(v);
      if (!d) return;
      if (part === 'XObject') { const t = at(d.get(N('Subtype'))); if (t !== N('Image')) stream(v, chain, depth + 1); }
      else if (part === 'Pattern') { if (v instanceof PDFStream) stream(v, chain, depth + 1); else state(at(d.get(N('ExtGState'))), chain, depth); }
      else if (part === 'Font') letters(d, chain, depth);
      else if (part === 'ExtGState') state(d, chain, depth);
    };
    const letters = (d, chain, depth) => { // a font whose letters are drawn by streams (Type 3)
      const ps = at(d.get(N('CharProcs')));
      if (!(ps instanceof PDFDict)) return;
      holders.add(d);
      const c = link(listOf(d), chain);
      let was = seen.get(d); if (!was) seen.set(d, was = new Set());
      if (was.has(c)) return;
      was.add(c);
      for (const v of ps.values()) stream(at(v), c, depth + 1);
    };
    const state = (d, chain, depth) => { // a graphics state: its soft mask, its font
      if (!(d instanceof PDFDict)) return;
      const m = at(d.get(N('SMask'))), f = at(d.get(N('Font')));
      if (m instanceof PDFDict) stream(at(m.get(N('G'))), chain, depth + 1);
      if (f instanceof PDFArray && f.size()) { const fd = dictOf(f.get(0)); if (fd) letters(fd, chain, depth); }
    };
    let out = null;
    try {
      const node = pages[i].node, top = link(at(node.getInheritableAttribute(N('Resources'))) instanceof PDFDict ? at(node.getInheritableAttribute(N('Resources'))) : null, null);
      holders.add(node);
      const names = contentsOf(node);
      if (!names) throw new Error('unread');
      useAll(names, top, 0);
      // what is drawn with the page: appearances of its notes, links and form fields, a button's pictures, and the fonts
      // their text would be written in
      const annots = node.Annots();
      if (annots) for (let j = 0; j < annots.size(); j++) {
        const a = dictOf(annots.get(j));
        if (!a) continue;
        const ap = dictOf(a.get(N('AP'))), mk = dictOf(a.get(N('MK')));
        if (ap) for (const v of ap.values().map(at)) { if (v instanceof PDFStream) stream(v, top, 1); else if (v instanceof PDFDict) for (const x of v.values()) stream(at(x), top, 1); }
        if (mk) for (const k of ['I', 'RI', 'IX']) stream(at(mk.get(N(k))), top, 1);
        const da = at(a.get(N('DA')));
        if (da instanceof PDFString || da instanceof PDFHexString) { const w = namesIn(da.asBytes()); if (!w) throw new Error('unread'); useAll(w, top, 1); }
      }
      out = { used, lists, holders };
    } catch { out = null; } // unsure
    known.set(i, out);
    return out;
  }
  const listAt = (i) => { const l = at(pages[i].node.getInheritableAttribute(N('Resources'))); return l instanceof PDFDict ? l : null; };
  // The lists a page starts from: its own and those of the appearances of its notes, links and fields
  const starts = (i) => {
    const out = new Set(), add = (v) => { const d = dictOf(v), l = d && listOf(d); if (l) out.add(l); }, l = listAt(i), annots = pages[i].node.Annots();
    if (l) out.add(l);
    if (annots) for (let j = 0; j < annots.size(); j++) { const a = dictOf(annots.get(j)), ap = a && dictOf(a.get(N('AP'))); if (ap) for (const v of ap.values().map(at)) { if (v instanceof PDFDict) v.values().forEach(add); else add(v); } }
    return out;
  };
  // every object that a list names, and that the lists of its forms, patterns and soft masks name: visit(reference), each
  // once. whole(part) gives a part of a list as it is in the file, also while it is shortened (trimLists)
  const reach = (list, visit, whole) => {
    const seen = new Set(), todo = [list];
    while (todo.length) {
      const l = todo.pop();
      if (!(l instanceof PDFDict) || seen.has(l)) continue;
      seen.add(l);
      for (const [, key] of PART) {
        const d = whole(at(l.get(key)));
        if (!(d instanceof PDFDict) || seen.has(d)) continue;
        seen.add(d);
        for (const v of d.values()) {
          if (v instanceof PDFRef) { if (seen.has(v)) continue; seen.add(v); visit(v); }
          const x = dictOf(v); if (!x) continue;
          todo.push(listOf(x));
          const m = dictOf(x.get(N('SMask'))), g = m && dictOf(m.get(N('G'))); if (g) todo.push(listOf(g)); // (of a graphics state)
        }
      }
    }
  };
  // outside(kept, whole) -> (reference) => whether a page that is not in `kept` reaches it too. Counted by the lists the pages start
  // from, each gone through once: a list that all pages of a long file share is not counted page by page.
  const counted = (pageNumbers, whole) => {
    const by = new Map(), out = new Map();
    for (const i of pageNumbers) for (const l of starts(i)) by.set(l, (by.get(l) || 0) + 1);
    for (const [l, n] of by) reach(l, (v) => out.set(v, (out.get(v) || 0) + n), whole);
    return out;
  };
  let total = null;
  const outside = (kept, whole) => { total ||= counted(pages.keys(), whole); const here = counted(kept, whole); return (v) => (total.get(v) || 0) > (here.get(v) || 0); };
  return { pages, marks, starts, reach, outside, listAt, indexOf, PART, at };
}

// Takes out of the lists that the pages `indices` lead to, in src itself, every name they do not use. Each change goes into
// undo (functions, to be called in reverse order after the copy). When every page of the file is copied nothing is left
// out, so nothing is read or changed.
//   -> { unsure(): the pages (from 0, sorted) with which something of a page left out may come along: a page that could not be
//        read, or that led to a list which had to be put back; asked after the copy's walk,
//        first: the pages that could not be read, for the walk to start from: what they lead to is then put down to them,
//        meets(d, i): to be called for each dictionary the copy reaches from page i; when it has a list that was shortened and
//        was not among the streams read here (a form of a page that could not be read, data another program stored with a
//        page), the list is put back, and the parts put back are given so that the caller can go through them too }
export function trimLists(L, src, indices, undo) {
  const { PDFDict, PDFName, PDFRef } = L, none = { unsure: () => [], first: [], meets: () => [] };
  const r = reader(L, src), kept = new Set(indices);
  if (kept.size >= r.pages.length) return none;
  const used = new Map(), lists = new Set(), holders = new Set(), unread = [], done = new Set();
  for (const i of kept) {
    const m = r.marks(i);
    if (!m) { unread.push(i); continue; }
    for (const [d, keys] of m.used) { let s = used.get(d); if (!s) used.set(d, s = new Set()); for (const k of keys) s.add(k); }
    for (const l of m.lists) lists.add(l);
    for (const h of m.holders) holders.add(h);
  }
  // the list of a page that could not be read stays whole, for every page that has it (the lists of its forms: see meets)
  for (const i of unread) { const l = r.listAt(i); if (l) for (const [, key] of r.PART) { const d = r.at(l.get(key)); if (d instanceof PDFDict) done.add(d); } }
  const ctx = src.context, short = new Map(); // the shorter copy of a part of a list -> { full: as it was, back: puts it back }
  for (const list of lists) for (const [, key] of r.PART) {
    const v = list.get(key), d = r.at(v);
    if (!(d instanceof PDFDict) || done.has(d) || short.has(d)) continue;
    done.add(d);
    const keys = used.get(d);
    if (r.indexOf(d).size <= (keys ? keys.size : 0)) continue;
    const less = PDFDict.withContext(ctx);
    if (keys) for (const k of keys) less.set(k, d.get(k));
    let ref = v; for (let k = 0; ctx.lookup(ref) instanceof PDFRef && k < 10; k++) ref = ctx.lookup(ref);
    const back = v instanceof PDFRef ? () => ctx.assign(ref, d) : () => list.set(key, d);
    if (v instanceof PDFRef) ctx.assign(ref, less); else list.set(key, less);
    short.set(less, { full: d, back });
    undo.push(back);
  }
  // said only when there is something that a page left out has too
  const whole = (d) => (short.has(d) ? short.get(d).full : d), said = new Set();
  let left = null;
  const others = (v) => (left ||= r.outside(kept, whole))(v);
  for (const i of unread) for (const l of r.starts(i)) { if (said.has(i)) break; r.reach(l, (v) => { if (!said.has(i) && others(v)) said.add(i); }, whole); }
  const unsure = () => [...said].sort((a, b) => a - b);
  if (!short.size) return { unsure, first: unread, meets: () => [] };
  const OWN = [PDFName.of('Resources'), PDFName.of('DR')];
  const meets = (d, i) => {
    if (holders.has(d)) return [];
    const out = [];
    for (const k of OWN) {
      const list = r.at(d.get(k));
      if (list instanceof PDFDict) for (const [, key] of r.PART) {
        const less = r.at(list.get(key)), x = short.get(less);
        if (!x) continue;
        x.back(); short.delete(less); out.push(x.full);
        if (x.full.entries().some(([n, v]) => !less.has(n) && v instanceof PDFRef && others(v))) said.add(i);
      }
    }
    return out;
  };
  return { unsure, first: unread, meets };
}

// ---------- layers ----------
// Whether a layer (an optional content group, 8.11) is shown when the file is opened stands in the catalog
// (/OCProperties), which pdf-lib does not copy: every layer the original kept hidden then showed (2026-12-24: a black box
// over an answer sheet's answers). Here the groups that the copied pages use come along with their part of the settings:
// the default configuration /D and the others (/Configs), each with BaseState, ON, OFF, Order, AS, Locked, RBGroups,
// Intent, ListMode, Name and Creator. Groups the copied pages do not use are not named in the new file.
//   markLayers(L, src, undo) puts a number on each group of src for the time of the copy -> the groups, null when there are none
//   carryLayers(L, src, out, copied, layers) gives out its /OCProperties, or adds to those it has (Merge PDF: several files)
//     -> { hidden: the names of the layers on the copied pages that the original opens hidden, lost: true when their
//     settings could not be carried, so what they hide may show }
const MARK = 'TgLayer';
export function markLayers(L, src, undo) {
  const { PDFDict, PDFArray, PDFName, PDFNumber, PDFRef } = L, N = (s) => PDFName.of(s), ctx = src.context;
  const props = src.catalog.lookup(N('OCProperties'));
  if (props === undefined) return null;
  const layers = { props, refs: [], broken: !(props instanceof PDFDict) };
  if (layers.broken) return layers;
  // the groups in /OCGs. One named only elsewhere in the settings is shown by PDF.js and Poppler whatever /OFF says (Poppler
  // also stops reading /OFF there), so nothing is carried for it
  const all = props.lookup(N('OCGs')), key = N(MARK);
  if (all instanceof PDFArray) for (const r of all.asArray()) {
    const d = r instanceof PDFRef ? ctx.lookup(r) : null;
    if (!(d instanceof PDFDict) || d.has(key)) continue;
    d.set(key, PDFNumber.of(layers.refs.length)); undo.push(() => d.delete(key)); layers.refs.push(r);
  }
  return layers;
}
export function carryLayers(L, src, out, copied, layers) {
  const { PDFDict, PDFArray, PDFName, PDFNumber, PDFRef, PDFStream, PDFString, PDFHexString } = L;
  const N = (s) => PDFName.of(s), ctx = out.context, key = N(MARK), said = { hidden: [], lost: false };
  // the copies of the groups that the copied pages lead to
  const now = new Map(), seen = new Set(), todo = copied.map((p) => p.node);
  while (todo.length) {
    let v = todo.pop(), ref = null;
    if (v instanceof PDFRef) { if (seen.has(v)) continue; seen.add(v); ref = v; v = ctx.lookup(v); }
    const d = v instanceof PDFDict ? v : v instanceof PDFStream ? v.dict : null;
    if (d) {
      const m = d.get(key);
      if (m instanceof PDFNumber) { if (ref) now.set(m.asNumber(), ref); else said.lost = true; }
      for (const x of d.values()) if (x instanceof PDFRef || x instanceof PDFDict || x instanceof PDFArray || x instanceof PDFStream) todo.push(x);
    } else if (v instanceof PDFArray) for (const x of v.asArray()) if (x instanceof PDFRef || x instanceof PDFDict || x instanceof PDFArray) todo.push(x);
  }
  for (const [, o] of ctx.enumerateIndirectObjects()) if (o instanceof PDFDict && o.get(key) instanceof PDFNumber) o.delete(key);
  if (layers.broken) { said.lost = true; return said; }
  if (!now.size) return said;
  try {
    const look = (v) => (v instanceof PDFRef ? src.context.lookup(v) : v);
    let read = 0; // (settings that name the same long lists again and again are not read to the end)
    const each = (a) => { if ((read += a.size() + 1) > MAX_ENTRIES) throw new Error('too many entries in the layer settings'); return a.asArray(); };
    const old = new Map(layers.refs.map((r, i) => [r, i]));
    const list = (v) => { const a = look(v); return a instanceof PDFArray ? each(a).filter((r) => old.has(r) && now.has(old.get(r))).map((r) => now.get(old.get(r))) : []; };
    const plain = (v) => { const o = look(v); return o instanceof PDFString || o instanceof PDFHexString || o instanceof PDFName ? o.clone() : o instanceof PDFArray && o.asArray().every((x) => look(x) instanceof PDFName) ? ctx.obj(o.asArray().map(look)) : null; };
    // the list of layers as a viewer shows it: nested arrays, a text first in one is its heading, an array after a group
    // holds the group's own; what a group left out had under it moves up to its place. seen: each array is read once (one
    // that holds itself would have no end)
    const order = (v, seen, depth = 0) => {
      const a = look(v), to = [];
      if (!(a instanceof PDFArray) || seen.has(a) || depth > 50) return to;
      seen.add(a);
      let before = false; // the entry before this one was a group, and it is kept
      each(a).forEach((x, i) => {
        if (old.has(x)) { before = now.has(old.get(x)); if (before) to.push(now.get(old.get(x))); return; }
        const o = look(x);
        if (o instanceof PDFArray) {
          const sub = order(x, seen, depth + 1), head = o.size() ? look(o.get(0)) : null, titled = head instanceof PDFString || head instanceof PDFHexString;
          if (sub.some((y) => y instanceof PDFRef || y instanceof PDFArray)) { if (titled || before) to.push(ctx.obj(sub)); else to.push(...sub); }
        } else if (i === 0 && depth && (o instanceof PDFString || o instanceof PDFHexString)) to.push(o.clone());
        before = false;
      });
      return to;
    };
    const settings = (v) => { // one configuration, with the copied groups only
      const c = look(v), d = ctx.obj({});
      if (!(c instanceof PDFDict)) return d;
      for (const k of ['Name', 'Creator', 'BaseState', 'Intent', 'ListMode']) { const x = c.get(N(k)) === undefined ? null : plain(c.get(N(k))); if (x) d.set(N(k), x); }
      for (const k of ['ON', 'OFF', 'Locked']) { const l = list(c.get(N(k))); if (l.length) d.set(N(k), ctx.obj(l)); }
      if (look(c.get(N('Order'))) instanceof PDFArray) d.set(N('Order'), ctx.obj(order(c.get(N('Order')), new Set())));
      const rb = look(c.get(N('RBGroups'))), as = look(c.get(N('AS')));
      if (rb instanceof PDFArray) { const l = each(rb).map(list).filter((g) => g.length > 1); if (l.length) d.set(N('RBGroups'), ctx.obj(l)); }
      if (as instanceof PDFArray) {
        const l = [];
        for (const x of each(as)) {
          const u = look(x); if (!(u instanceof PDFDict)) continue;
          const g = list(u.get(N('OCGs'))); if (!g.length) continue;
          const e = ctx.obj({ OCGs: g }); for (const k of ['Event', 'Category']) { const y = u.get(N(k)) === undefined ? null : plain(u.get(N(k))); if (y) e.set(N(k), y); }
          l.push(e);
        }
        if (l.length) d.set(N('AS'), ctx.obj(l));
      }
      return d;
    };
    const D = settings(layers.props.get(N('D')));
    const inList = (d, k) => { const a = d.lookup(N(k)); return new Set(a instanceof PDFArray ? a.asArray() : []); };
    const off = N('OFF'), base = D.get(N('BaseState')) === off, ON = inList(D, 'ON'), OFF = inList(D, 'OFF');
    const groups = [...now.keys()].sort((a, b) => a - b).map((i) => now.get(i));
    const isOff = (g) => OFF.has(g) || (base && !ON.has(g)); // BaseState first, then ON, then OFF (8.11.4.3)
    for (const g of groups) if (isOff(g)) { const nm = ctx.lookup(g).lookup(N('Name')); said.hidden.push(nm instanceof PDFString || nm instanceof PDFHexString ? nm.decodeText() : ''); }
    const has = out.catalog.lookup(N('OCProperties'));
    if (!(has instanceof PDFDict)) {
      const props = ctx.obj({ OCGs: groups, D }), more = look(layers.props.get(N('Configs')));
      if (more instanceof PDFArray && more.size()) props.set(N('Configs'), ctx.obj([...new Set(each(more).map(look))].map(settings)));
      out.catalog.set(N('OCProperties'), ctx.register(props));
      return said;
    }
    // a second file into the same new one: its groups join the settings that are there, each with the state it had. (Other
    // configurations than the default one stay those of the first file.)
    const to = has.lookup(N('D')), join = (d, k, l) => { if (!l.length) return; const a = d.lookup(N(k)); if (a instanceof PDFArray) l.forEach((x) => a.push(x)); else d.set(N(k), ctx.obj(l)); };
    const toOff = to.get(N('BaseState')) === off;
    join(has, 'OCGs', groups);
    join(to, 'OFF', groups.filter(isOff)); join(to, 'ON', toOff ? groups.filter((g) => !isOff(g)) : []);
    if (!(to.lookup(N('Order')) instanceof PDFArray) && D.has(N('Order'))) to.set(N('Order'), ctx.obj(inList(has, 'OCGs').size > groups.length ? [...inList(has, 'OCGs')].filter((g) => !groups.includes(g)) : []));
    for (const k of ['Order', 'Locked', 'RBGroups', 'AS']) if (D.lookup(N(k)) instanceof PDFArray) join(to, k, D.lookup(N(k)).asArray());
  } catch (e) { console.warn(e); said.lost = true; }
  return said;
}
